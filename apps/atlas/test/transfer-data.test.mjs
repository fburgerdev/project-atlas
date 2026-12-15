import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createTransferData } from '../transfer-data.mjs';
import { createSecrets } from '../secrets.mjs';

// Stand-in for the separately tested age service. No test needs installed identities or credentials.
const marker = '-----BEGIN AGE ENCRYPTED FILE-----\n';
const secrets = {
  encrypt: async obj => marker + Buffer.from(JSON.stringify(obj)).toString('base64'),
  decrypt: async text => JSON.parse(Buffer.from(text.slice(marker.length), 'base64')),
};
const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding: 'utf8', windowsHide: true}).trim();
async function setup(t, crypt = secrets) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-handover-test-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const repo = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', repo);
  function device(name) {
    const dataFor = app => path.join(root, name, 'apps', app);
    const stateDir = path.join(root, name, 'private');
    return {...createTransferData({repo, stateDir, dataFor, secrets: crypt}), dir: dataFor('athena'), stateDir};
  }
  const a = device('a'), b = device('b');
  await fs.mkdir(a.dir, {recursive: true});
  return {a, b, repo};
}
test('exact encrypted snapshot, unchanged head, reverse handover including deletions', async t => {
  const {a,b,repo} = await setup(t);
  const {revision: base} = await a.preflight('athena');
  await fs.writeFile(path.join(a.dir, 'waiting.json'), '{"updated":true}\n');
  await fs.writeFile(path.join(a.dir, 'gtd-before-area-parents.json'), '{}');
  await fs.writeFile(path.join(a.dir, 'gtd-before-wait-correction.json'), '{}');
  await fs.mkdir(path.join(a.dir, 'Agent','Review'),{recursive:true});
  await fs.writeFile(path.join(a.dir, 'Agent','AGENT.md'),'Shared Athena guide');
  await fs.writeFile(path.join(a.dir, 'Agent','Review','Rules.md'),'Supporting instructions');
  await fs.mkdir(path.join(a.dir, 'workflows'));
  await fs.writeFile(path.join(a.dir, 'workflows', 'weekly.json'), '{"nodes":[]}\n');
  const first = await a.publish('athena', base);
  assert.match(first.revision, /^[0-9a-f]{40}$/);
  assert.equal(git(repo, 'ls-tree', '--name-only', first.revision), 'state.age');
  assert.deepEqual(await a.publish('athena', base), first);
  await b.preflight('athena', {role: 'target'});
  await b.receive('athena', first.revision);
  await assert.rejects(fs.stat(path.join(b.dir, 'gtd-before-area-parents.json')), {code:'ENOENT'});
  await assert.rejects(fs.stat(path.join(b.dir, 'gtd-before-wait-correction.json')), {code:'ENOENT'});
  await assert.rejects(fs.stat(path.join(b.dir,'Agent')), {code:'ENOENT'});
  assert.equal(await fs.readFile(path.join(b.dir, 'waiting.json'), 'utf8'), '{"updated":true}\n');
  await fs.unlink(path.join(b.dir, 'waiting.json'));
  const next = await b.publish('athena', first.revision);
  assert.notEqual(next.revision, first.revision);
  await assert.rejects(a.receive('athena', first.revision), /remote head/);
  await a.receive('athena', next.revision);
  assert.equal(await fs.readFile(path.join(a.dir, 'gtd-before-area-parents.json'),'utf8'), '{}');
  await assert.rejects(fs.stat(path.join(a.dir, 'waiting.json')), {code:'ENOENT'});
  assert.deepEqual(await a.receive('athena', next.revision), next);
});
test('failed remote push leaves local data intact and retryable', async t => {
  const {a,repo} = await setup(t);
  const hook = path.join(repo, 'hooks', 'pre-receive');
  await fs.writeFile(hook, '#!/bin/sh\nexit 1\n', {mode:0o755});
  await fs.writeFile(path.join(a.dir,'waiting.json'), '{}');
  await assert.rejects(a.publish('athena', null), /push failed/);
  assert.equal(git(repo, 'for-each-ref'), '');
  assert.equal(await fs.readFile(path.join(a.dir,'waiting.json'), 'utf8'), '{}');
  await fs.unlink(hook);
  assert.ok((await a.publish('athena', null)).revision);
});
test('refuses divergent destination data, secret files and unsupported apps', async t => {
  const {a,b} = await setup(t);
  await fs.writeFile(path.join(a.dir, 'waiting.json'), '{"a":1}');
  const {revision} = await a.publish('athena', null);
  await fs.mkdir(b.dir, {recursive: true});
  await fs.writeFile(path.join(b.dir, 'waiting.json'), '{"b":1}');
  await assert.rejects(b.receive('athena', revision), /local changes/);
  await assert.rejects(b.publish('athena', null), /head changed/);
  assert.equal(await fs.readFile(path.join(b.dir, 'waiting.json'), 'utf8'), '{"b":1}');
  await fs.writeFile(path.join(a.dir, '.env'), 'local=yes');
  await assert.rejects(a.preflight('athena'), /storage layout/);
  await assert.rejects(a.preflight('odysseus'), /Unsupported/);
});

test('real age round trip with a disposable identity', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-age-test-'));
  t.after(() => fs.rm(tmp, {recursive:true, force:true}));
  const key = path.join(tmp, 'identity');
  try { execFileSync('age-keygen', ['-o', key], {windowsHide:true, stdio:'ignore'}); }
  catch (error) { if (error.code === 'ENOENT') return t.skip('age-keygen unavailable'); throw error; }
  const previous = process.env.ATLAS_AGE_IDENTITY, recipient = process.env.ATLAS_AGE_RECIPIENT;
  process.env.ATLAS_AGE_IDENTITY = key;
  delete process.env.ATLAS_AGE_RECIPIENT;
  const crypt = createSecrets();
  if (previous === undefined) delete process.env.ATLAS_AGE_IDENTITY;
  else process.env.ATLAS_AGE_IDENTITY = previous;
  if (recipient !== undefined) process.env.ATLAS_AGE_RECIPIENT = recipient;
  assert.equal((await crypt.init()).available, true);
  const {a,b,repo} = await setup(t, crypt);
  const bytes = '{"test":"age round trip"}';
  await fs.writeFile(path.join(a.dir, 'waiting.json'), bytes);
  const {revision} = await a.publish('athena', null);
  const blob = git(repo, 'show', revision + ':state.age');
  assert.ok(blob.startsWith(marker));
  assert.ok(!blob.includes(bytes));
  await b.receive('athena', revision);
  assert.equal(await fs.readFile(path.join(b.dir, 'waiting.json'), 'utf8'), bytes);
});

test('portable files round trip by contract, leaving device-local data in place', async t => {
  const {a,b} = await setup(t);
  const local = (node, app, rel) => path.join(path.dirname(node.dir), app, rel);
  async function put(node, app, rel, text) {
    const file = local(node,app,rel);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,text);
  }
  for (const [app,files] of Object.entries({
    chronos:['entries.json','calendar-sync.json','calendar.json','calendar-transfer.json'], hermes:['items.json','inbox-feed/123.json','contacts.json','consumer.json'],
    deadalus:['Artifacts/Notes and lists/Idea.md','threads.json','echo-publication.json'],
    agora:[], dio:[], ktesios:[], mnemo:[], talos:[],
  })) {
    for (const rel of files) await put(a,app,rel,rel.endsWith('.md') ? '# Idea' : '{}');
    for (const node of [a,b]) {
      await put(node,app,'inspector-exchanges.json',node === a ? 'source' : 'target');
      if (app === 'hermes') await put(node,app,'whatsapp-auth/creds.json',node === a ? 'private' : 'local');
    }
    await a.preflight(app);
    await b.preflight(app,{role:'target'});
    const {revision} = await a.publish(app,null);
    await b.receive(app,revision);
    for (const rel of files)
      assert.equal(await fs.readFile(local(b,app,rel),'utf8'),rel.endsWith('.md') ? '# Idea' : '{}');
    assert.equal(await fs.readFile(local(b,app,'inspector-exchanges.json'),'utf8'),'target');
    if (app === 'hermes') assert.equal(await fs.readFile(local(b,app,'whatsapp-auth/creds.json'),'utf8'),'local');
  }
  for (const localOnly of ['Artifacts/Notes and lists/files/image.png','Artifacts/.obsidian/workspace.json',
      'Artifacts/.DS_Store','Artifacts/Hestia/Pool.md.tmp','consumer.json.tmp','threads.json.tmp']) {
    await put(a,'deadalus',localOnly,'local');
    await put(b,'deadalus',localOnly,'keep');
  }
  const {revision} = await a.preflight('deadalus');
  await put(a,'deadalus','Artifacts/Notes and lists/Idea.md','# Updated');
  const next = await a.publish('deadalus',revision);
  await b.receive('deadalus',next.revision);
  assert.equal(await fs.readFile(local(b,'deadalus','Artifacts/Notes and lists/Idea.md'),'utf8'),'# Updated');
  assert.equal(await fs.readFile(local(b,'deadalus','Artifacts/Notes and lists/files/image.png'),'utf8'),'keep');
  await put(a,'deadalus','Artifacts/.git/hidden.md','ignored');
  await assert.rejects(a.preflight('deadalus'),/storage layout/);
  await put(a,'hermes','passwords.json','{}');
  await assert.rejects(a.preflight('hermes'),/storage layout/);
});

test('Hestia transfers conversations without moving credentials or overwriting uploads', async t => {
  const {a,b} = await setup(t);
  const dir = device => path.join(device.dir,'..','hestia');
  for (const device of [a,b]) {
    const home = dir(device);
    await fs.mkdir(path.join(home,'threads','example','uploads'),{recursive:true});
    await fs.writeFile(path.join(home,'config.json'),device === a ? 'source' : 'target');
  }
  const thread = path.join('threads','example');
  await fs.writeFile(path.join(dir(a),thread,'messages.jsonl'),'{"text":"🔎"}\n'.repeat(10000));
  await fs.writeFile(path.join(dir(a),thread,'uploads','private.md'),'private');
  await fs.writeFile(path.join(dir(a),'google-token.json'),'private');
  await fs.writeFile(path.join(dir(a),'notes-for-claude.md'),'Note awaiting review');
  const batch = path.join('extractions','pending','transcripts');
  await fs.mkdir(path.join(dir(a),batch),{recursive:true});
  await fs.writeFile(path.join(dir(a),batch,'batch.json'),'private');
  await fs.writeFile(path.join(dir(a),batch,'Notes for Claude.md'),'private');
  const first = await a.publish('hestia',(await a.preflight('hestia')).revision);
  await b.preflight('hestia',{role:'target'});
  await b.receive('hestia',first.revision);
  assert.equal(await fs.readFile(path.join(dir(b),thread,'messages.jsonl'),'utf8'),'{"text":"🔎"}\n'.repeat(10000));
  assert.equal(await fs.readFile(path.join(dir(b),'config.json'),'utf8'),'target');
  assert.equal(await fs.readFile(path.join(dir(b),'notes-for-claude.md'),'utf8'),'Note awaiting review');
  for (const file of ['google-token.json',path.join(thread,'uploads','private.md'),batch])
    await assert.rejects(fs.access(path.join(dir(b),file)),{code:'ENOENT'});
  await fs.writeFile(path.join(dir(a),thread,'thread.json'),'{}');
  await assert.rejects(a.preflight('hestia',{role:'target'}),/local changes/);
});
