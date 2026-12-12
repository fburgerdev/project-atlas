import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { inspectStandaloneLyra, lyraAdoptionDecision, adoptLyraPair } from '../lyra-adoption.mjs';
import fs from 'node:fs';
import os from 'node:os';
import { openDb } from '../../lyra/server/db.js';
import { inspectLyraLibrary, prepareLyraStandby, checkLyraCredentials } from '../../lyra/server/handover.js';

test('conflict preview performs zero writes and accepted choice prepares before starting', async () => {
  const writes = [];
  const pair = {devices:['laptop','pi'], inspect:async device => ({device, verified:true,
    snapshot:device, standalone:device === 'pi'}), prepare:async id => writes.push('prepare '+id),
    reconcile:async id => writes.push('route '+id)};
  const result = await adoptLyraPair(pair);
  assert.deepEqual(writes, []);
  await adoptLyraPair({...pair, choice:result.choices[1]});
  assert.deepEqual(writes, ['prepare pi','prepare laptop','route pi','route laptop']);
});

test('competing standby database and embedded login survive adoption', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lyra-adoption-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const runtime = path.join(root,'runtime');
  const db = openDb(path.join(runtime,'music.db'));
  db.prepare('INSERT INTO kv VALUES (?,?)').run('spotify_tokens', JSON.stringify({refresh:'fixture'}));
  db.close();
  const before = inspectLyraLibrary(runtime);
  prepareLyraStandby([],runtime,'different');
  assert.equal(checkLyraCredentials(runtime),true);
  assert.equal(inspectLyraLibrary(runtime).snapshot,null);
  const archive = fs.readdirSync(root).find(name => name.startsWith('.lyra-preserved-'));
  assert.deepEqual(inspectLyraLibrary(path.join(root,archive,'library')),before);
});

test('conflicts require a choice bound to current content on two verified devices', () => {
  const peers = ['pi','laptop'].map(device => ({device, verified:true, snapshot:device, standalone:device === 'pi'}));
  const preview = lyraAdoptionDecision(peers);
  assert.equal(preview.choices.length, 2);
  assert.deepEqual(lyraAdoptionDecision(peers, preview.choices[0]), {owner:'pi',snapshot:'pi'});
  peers[1].snapshot = 'other-updated';
  assert.throws(() => lyraAdoptionDecision(peers, preview.choices[0]), /changed/);
  peers[0].snapshot = 'updated';
  assert.throws(() => lyraAdoptionDecision(peers, preview.choices[0]), /changed/);
  peers[1].verified = false;
  assert.throws(() => lyraAdoptionDecision(peers), /verified/);
});

test('standalone evidence binds the running Node process to the approved program and data', async () => {
  const cwd = path.resolve('lyra'), dir = path.resolve('music');
  const options = {platform:'linux', appDirs:[cwd], dataDirs:[dir],
    run:async (_, args) => ({ok:true,out:args.includes('app-lyra.service') ? 'LoadState=not-found'
      : 'LoadState=loaded\nMainPID=123\nActiveState=active'}),
    realpath:async file => file.endsWith('/exe') ? '/usr/bin/node' : cwd,
    readFile:async file => file.endsWith('cmdline') ? 'node\0server/index.js\0' : 'MUSIC_DATA='+dir+'\0',
    inspectLibrary:async () => ({login:true,snapshot:'verified'})};
  assert.equal((await inspectStandaloneLyra(options)).snapshot, 'verified');
  const withoutData = {...options, defaultData:dir, readFile:async file => file.endsWith('environ') ? 'PORT=4800\0' : options.readFile(file)};
  assert.equal((await inspectStandaloneLyra(withoutData)).snapshot, 'verified');
  await assert.rejects(inspectStandaloneLyra({...options,dataDirs:[]}), /Unverified/);
});
