import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { inspectStandaloneLyra, lyraAdoptionDecision, adoptLyraPair, auditLyraParticipation, verifyAdoptionPair } from '../lyra-adoption.mjs';
import { lyraPeer } from '../lyra-peer.mjs';
import fs from 'node:fs';
import os from 'node:os';
import { openDb } from '../../lyra/server/db.js';
import { adoptStandaloneLyra, inspectLyraLibrary, prepareLyraStandby, checkLyraCredentials } from '../../lyra/server/handover.js';

test('only Lyra-specific evidence on a third device blocks the selected pair', () => {
  const devices = ['hub','laptop'];
  auditLyraParticipation({devices, services:{pi:{athena:'https://pi.test.ts.net/'}}});
  for (const [evidence, reason] of [
    [{grant:{owner:'pi'}}, /pi: existing Lyra grant/],
    [{initialOwner:'pi'}, /pi: configured initial/],
    [{transfer:{from:'laptop',to:'pi',phase:'sending'}}, /Pending Lyra transfer laptop to pi/],
    [{transfer:{from:'laptop',to:'pi',phase:'away'}}, /pi: Lyra transfer destination/],
    [{intent:{libraries:[{device:'pi'}]}}, /pi: unfinished/],
    [{installs:[{device:'pi',local:true}]}, /pi: known Lyra installation/],
    [{services:{pi:{lyra:'https://pi.test.ts.net/'}}}, /pi: configured Lyra service/],
  ]) assert.throws(() => auditLyraParticipation({devices,...evidence}),reason);
});

test('a different pair cannot take over an interrupted reconciliation with both grants prepared', () => {
  const intent = {owner:'hub',snapshot:'original',homeId:'home',
    libraries:[{device:'hub',snapshot:'original'},{device:'laptop',snapshot:null}]};
  const peers = ['hub','pi'].map(device => ({device,verified:true,homeId:'home',prepared:true,
    snapshot:device === 'hub' ? 'original' : null,owner:'hub',intent}));
  assert.throws(() => lyraAdoptionDecision(peers), /different pair/);
  assert.throws(() => verifyAdoptionPair(['hub','laptop'],'hub','pi',intent), /authenticated peer/);
});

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

test('standalone adoption preserves a conflicting checkout and uses only the verified service login', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'lyra-active-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const active = path.join(root,'standalone');
  const runtime = path.join(root,'data-project-atlas','apps','lyra');
  for (const [dir,value] of [[active,'active'],[runtime,'previous']]) {
    const db = openDb(path.join(dir,'music.db'));
    db.prepare('INSERT INTO kv VALUES (?,?)').run('mood',JSON.stringify(value));
    db.close();
    fs.writeFileSync(path.join(dir,'spotify.local.json'),JSON.stringify({spotify_tokens:{refresh:value}}),{mode:0o600});
  }
  const original = inspectLyraLibrary(active);
  const previous = inspectLyraLibrary(runtime);
  assert.throws(() => adoptStandaloneLyra(active,runtime,previous.snapshot), /changed/);
  assert.deepEqual(inspectLyraLibrary(runtime),previous);
  adoptStandaloneLyra(active,runtime,original.snapshot);
  assert.deepEqual(inspectLyraLibrary(active),original);
  assert.deepEqual(inspectLyraLibrary(runtime),original);
  const login = dir => JSON.parse(fs.readFileSync(path.join(dir,'spotify.local.json'))).spotify_tokens.refresh;
  assert.equal(login(runtime),'active');
  const archive = fs.readdirSync(root).find(name => name.startsWith('.lyra-preserved-'));
  const preserved = path.join(root,archive,'library');
  assert.deepEqual(inspectLyraLibrary(preserved),previous);
  assert.equal(login(preserved),'previous');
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

test('a stopped source only resumes the verified devices, data home and library choice', async () => {
  const peers = ['pi','laptop'].map(device => ({device,verified:true,homeId:'home',
    snapshot:device,standalone:device === 'pi'}));
  const pair = {devices:peers.map(p => p.device), inspect:async id => peers.find(p => p.device === id),
    prepare:async (id, command) => {
      assert.equal(id,'pi');
      peers[0].intent = command.intent;
      peers[0].standalone = false;
      throw new Error('interrupted');
    }, reconcile:() => assert.fail()};
  const {choices} = await adoptLyraPair(pair);
  await assert.rejects(adoptLyraPair({...pair,choice:choices[0]}), /interrupted/);
  assert.deepEqual(lyraAdoptionDecision(peers), {owner:'pi',snapshot:'pi'});
  assert.throws(() => lyraAdoptionDecision(peers,choices[1]), /interrupted adoption/);
  assert.throws(() => lyraAdoptionDecision(peers.map(p => ({...p, homeId:'other'}))), /interrupted adoption/);
  peers[1].snapshot = 'new library';
  assert.throws(() => lyraAdoptionDecision(peers), /interrupted adoption/);
});

test('a missing standby login blocks adoption before stopping the owner', async () => {
  const inspect = async device => ({device,verified:true,snapshot:device === 'pi' ? 'library' : null,
    standalone:device === 'pi'});
  await assert.rejects(adoptLyraPair({devices:['pi','laptop'], inspect, preflight:async id => {
    if (id === 'laptop') throw new Error('Restore login');
    return inspect(id);
  }, prepare:() => assert.fail('service stopped'), reconcile:() => assert.fail('worker started')}), /Restore login/);
});

test('lost bootstrap reply resumes the first publication and rejects a different epoch', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'lyra-bootstrap-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const intent = {owner:'pi',snapshot:'original',published:null};
  const adoption = {...intent,intent, verify:async () => {}};
  let published = null, bootstraps = 0, serviceChecks = 0;
  const boot = () => lyraPeer({file:path.join(dir,'grant.json'),device:'pi',read:async () => published,
    bootstrap:async () => {
      bootstraps++;
      published = {owner:'pi',epoch:1,revision:1,snapshot:'original'};
      throw new Error('lost bootstrap response');
    }, service:async () => {serviceChecks++;}, prepare:async () => {}, credentials:async () => {},
    runtimeReady:async () => {}, verify:async record => assert.equal(record.snapshot,'original')});
  await assert.rejects(boot().prepare(adoption),/lost bootstrap response/);
  const peer = boot();
  assert.equal(peer.mayRun(),false);
  published.epoch = 2;
  await assert.rejects(peer.prepare(adoption),/publication changed/);
  assert.equal(serviceChecks,1);
  published.epoch = 1;
  await peer.prepare(adoption);
  assert.equal(bootstraps,1);
  assert.equal(peer.mayRun(),true);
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
  assert.equal((await inspectStandaloneLyra(options)).dir, dir);
  const withoutData = {...options, defaultData:dir, readFile:async file => file.endsWith('environ') ? 'PORT=4800\0' : options.readFile(file)};
  assert.equal((await inspectStandaloneLyra(withoutData)).snapshot, 'verified');
  await assert.rejects(inspectStandaloneLyra({...options,dataDirs:[]}), /Unverified/);
});
