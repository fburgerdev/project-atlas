import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { once } from 'node:events';
import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createRunner } from '../runner.mjs';
import { appOwnerLedger, appOwnership } from '../app-ownership.mjs';
import { createTransferData } from '../transfer-data.mjs';
import { createTransferCoordinator, transferAdapters } from '../transfer-coordinator.mjs';

const project = fileURLToPath(new URL('../../../', import.meta.url));
async function freePort(assigned) {
  // Both runners restart on their original ports. Avoid ephemeral client ports.
  for (let attempt = 0; attempt < 100; attempt++) {
    const port = randomInt(16000, 30000);
    if (assigned.has(port)) continue;
    const probe = net.createServer().listen(port, '127.0.0.1');
    try { await once(probe, 'listening'); }
    catch (error) {
      if (error.code === 'EADDRINUSE') continue;
      throw error;
    }
    await new Promise(resolve => probe.close(resolve));
    assigned.add(port);
    return port;
  }
  throw new Error('Could not allocate distinct handover test ports');
}

test('two isolated runners transfer real Athena and Git data, retry target startup and return', { timeout: 90000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-handover-pair-'));
  const remote = path.join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote], { windowsHide: true });
  const nodes = {}, runners = {}, folders = {};
  const ledger = appOwnerLedger(path.join(root, 'ownership.json'));
  ledger.initialize({ athena: 'a', dio: 'a' });
  t.after(async () => {
    await Promise.all(Object.values(runners).map(runner => runner.stopAll()));
    await fs.rm(root, { force: true, recursive: true });
  });
  // Keep the test independent of a machine key. Git receives opaque test ciphertext.
  const store = new Map();
  const secrets = {
    encrypt: async value => {
      const cipher = '-----BEGIN AGE ENCRYPTED FILE-----\n' + randomUUID();
      store.set(cipher, structuredClone(value)); return cipher;
    },
    decrypt: async cipher => structuredClone(store.get(cipher)),
  };
  const destinationManifest = path.join(root, 'b', 'apps', 'athena', 'atlas.json');
  const assignedPorts = new Set();
  for (const id of ['a', 'b']) {
    const dir = path.join(root, id);
    for (const rel of ['apps/athena', 'apps/record-files.mjs', 'apps/chronos/lib/model.mjs', 'apps/clarification-key.mjs', 'apps/mnemo/lib', 'apps/echo-consumers.mjs', 'apps/model-provider.mjs', 'apps/workspace-tools.mjs', 'apps/agent-guide.mjs', 'apps/dio', 'apps/atlas/client', 'apps/hermes/lib/classify.mjs', 'apps/hermes/lib/feed.mjs', 'apps/hermes/lib/chats.mjs', 'packages/lib-ui'])
      await fs.cp(path.join(project, rel), path.join(dir, rel), { recursive: true });
    for (const app of ['athena', 'dio']) {
      const file = path.join(dir, 'apps', app, 'atlas.json');
      const manifest = JSON.parse(await fs.readFile(file));
      manifest.port = await freePort(assignedPorts);
      if (id === 'b' && app === 'athena') manifest.health = '/missing-health-endpoint';
      manifest.env = { ...manifest.env, ATLAS_URL: 'http://127.0.0.1:1', HERMES_URL: 'http://127.0.0.1:1', HESTIA_URL: 'http://127.0.0.1:1', MNEMO_URL: 'http://127.0.0.1:1' };
      await fs.writeFile(file, JSON.stringify(manifest));
    }
    const dataFor = app => path.join(dir, 'data', app);
    folders[id] = dataFor('athena');
    const activating = new Set();
    const ownership = appOwnership({ device: () => id, readOwners: () => ledger.snapshot().owners, compareAndMove: ledger.move });
    const runner = runners[id] = createRunner({ repo: dir, names: id === 'a' ? ['athena', 'dio'] : [],
      dataFor, logDir: dir, stateFile: path.join(dir, 'timers.json'),
      launchAllowed: app => (nodes[id].permitsRun(app) || activating.has(app)) &&
        ownership.canLaunch(app, nodes[id].records()[app], activating.has(app)) });
    const data = createTransferData({ repo: remote, stateDir: path.join(dir, 'revisions'), dataFor, secrets });
    const adapters = transferAdapters({ runner, data, activating, preflight: async () => {}, installed: async () => {} });
    nodes[id] = createTransferCoordinator({ ...adapters, ...ownership, file: path.join(dir, 'journal.json'), device: () => id,
      peers: () => [id === 'a' ? 'b' : 'a'],
      request: (target, op, record) => nodes[target].receive(id, op, record),
    });
    await runner.init();
  }
  for (let n = 0; n < 200 && !runners.a.transfer.inspect('athena').supported; n++) await delay(50);
  const pids = () => runners.a.list().filter(row => row.name === 'dio').map(row => row.pid);
  const unrelated = pids();
  assert.ok(unrelated.every(Boolean));
  const treeUrl = id => 'http://127.0.0.1:' + runners[id].list().find(row => row.name === 'athena').port + '/api/trees/gtd';
  async function pendingWrite(id, revision, move) {
    const req = http.request(treeUrl(id), { method:'POST', headers:{'Content-Type':'application/json'} });
    const reply = once(req, 'response');
    req.write(JSON.stringify({revision, op:'add', type:'area', title:'Written on ' + id}).slice(0, -1));
    const moving = move();
    try {
      for (let i = 0; i < 500 && !runners[id].transfer.inspect('athena').fenced; i++) await delay(20);
      assert.equal(runners[id].transfer.inspect('athena').fenced, true);
    } finally { req.end('}'); }
    const [response] = await reply;
    response.resume();
    assert.equal(response.statusCode, 200);
    await moving;
  }
  await fs.mkdir(path.join(folders.a, 'workflows'), { recursive: true });
  const fixture = id => path.join(folders[id], 'workflows', 'fixture.json');
  await fs.writeFile(fixture('a'), '{"version":1}');
  await pendingWrite('a', 0, () => assert.rejects(nodes.a.move('athena', 'b'), /startup was not verified/));
  const outgoing = nodes.a.records().athena;
  assert.equal(outgoing.phase, 'sending');
  assert.equal(ledger.snapshot().owners.athena, 'a');
  for (const runner of Object.values(runners)) {
    await runner.restart('athena');
    assert.equal(runner.transfer.inspect('athena').running, false);
  }
  const manifest = JSON.parse(await fs.readFile(destinationManifest));
  manifest.health = '/api/health';
  await fs.writeFile(destinationManifest, JSON.stringify(manifest));
  await nodes.a.move('athena', 'b', outgoing.id);
  assert.equal(await fs.readFile(fixture('b'), 'utf8'), '{"version":1}');
  assert.equal(await runners.b.health('athena'), true);
  assert.equal(ledger.snapshot().owners.athena, 'b');
  assert.equal((await (await fetch(treeUrl('b'))).json()).nodes[0].title, 'Written on a');
  await fs.unlink(fixture('b'));
  await pendingWrite('b', 1, () => nodes.b.move('athena', 'a', null, outgoing.id));
  await assert.rejects(fs.stat(fixture('a')), {code:'ENOENT'});
  const result = await (await fetch(treeUrl('a'))).json();
  assert.deepEqual(result.nodes.map(n => n.title).sort(), ['Written on a', 'Written on b']);
  assert.equal(await runners.a.health('athena'), true);
  assert.equal(ledger.snapshot().owners.athena, 'a');
  assert.equal(runners.b.transfer.inspect('athena').running, false);
  assert.deepEqual(pids(), unrelated);
});
