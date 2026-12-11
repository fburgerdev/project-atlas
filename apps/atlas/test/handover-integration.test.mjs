import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createRunner } from '../runner.mjs';
import { createTransferData } from '../transfer-data.mjs';
import { createTransferCoordinator, transferAdapters } from '../transfer-coordinator.mjs';

const project = fileURLToPath(new URL('../../../', import.meta.url));
async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

test('two isolated runners transfer real Athena and Git data, retry target startup and return', { timeout: 90000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-handover-pair-'));
  const remote = path.join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote], { windowsHide: true });
  const nodes = {}, runners = {}, folders = {};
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
  let failStart = true;
  for (const id of ['a', 'b']) {
    const dir = path.join(root, id);
    for (const rel of ['apps/athena', 'apps/dio', 'apps/hermes/lib/classify.mjs', 'packages/lib-ui/tokens.css'])
      await fs.cp(path.join(project, rel), path.join(dir, rel), { recursive: true });
    for (const app of ['athena', 'dio']) {
      const file = path.join(dir, 'apps', app, 'atlas.json');
      const manifest = JSON.parse(await fs.readFile(file));
      manifest.port = await freePort();
      manifest.env = { ...manifest.env, HERMES_URL: 'http://127.0.0.1:1', HESTIA_URL: 'http://127.0.0.1:1', MNEMO_URL: 'http://127.0.0.1:1' };
      await fs.writeFile(file, JSON.stringify(manifest));
    }
    const dataFor = app => path.join(dir, 'data', app);
    folders[id] = dataFor('athena');
    const activating = new Set();
    const runner = runners[id] = createRunner({ repo: dir, names: id === 'a' ? ['athena', 'dio'] : ['dio'],
      dataFor, logDir: dir, stateFile: path.join(dir, 'timers.json'),
      launchAllowed: app => nodes[id].permitsRun(app) || activating.has(app) });
    const data = createTransferData({ repo: remote, stateDir: path.join(dir, 'revisions'), dataFor, secrets });
    const adapters = transferAdapters({ runner, data, activating, preflight: async () => {}, installed: async () => {} });
    nodes[id] = createTransferCoordinator({ ...adapters, file: path.join(dir, 'journal.json'), device: () => id,
      peers: () => [id === 'a' ? 'b' : 'a'],
      request: (target, op, record) => nodes[target].receive(id, op, record),
      async start(app) {
        if (id === 'b' && failStart) throw new Error('injected start failure');
        await adapters.start(app);
      },
    });
    await runner.init();
  }
  for (let n = 0; n < 200 && !runners.a.transfer.inspect('athena').supported; n++) await delay(50);
  const pids = () => Object.values(runners).map(r => r.list().find(row => row.name === 'dio').pid);
  const unrelated = pids();
  assert.ok(unrelated.every(Boolean));
  await fs.mkdir(path.join(folders.a, 'workflows'), { recursive: true });
  const fixture = id => path.join(folders[id], 'workflows', 'fixture.json');
  await fs.writeFile(fixture('a'), '{"version":1}');
  await assert.rejects(nodes.a.move('athena', 'b'), /injected start failure/);
  const outgoing = nodes.a.records().athena;
  assert.equal(outgoing.phase, 'sending');
  for (const runner of Object.values(runners)) {
    await runner.restart('athena');
    assert.equal(runner.transfer.inspect('athena').running, false);
  }
  failStart = false;
  await nodes.a.move('athena', 'b', outgoing.id);
  assert.equal(await fs.readFile(fixture('b'), 'utf8'), '{"version":1}');
  assert.equal(await runners.b.health('athena'), true);
  await fs.writeFile(fixture('b'), '{"version":2}');
  await nodes.b.move('athena', 'a', null, outgoing.id);
  assert.equal(await fs.readFile(fixture('a'), 'utf8'), '{"version":2}');
  assert.equal(await runners.a.health('athena'), true);
  assert.equal(runners.b.transfer.inspect('athena').running, false);
  assert.deepEqual(pids(), unrelated);
});
