import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once, EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { waitingServer } from '../../athena/lib/http.mjs';
import { createRunner } from '../runner.mjs';
import { drainChild, transferReason } from '../transfer-lifecycle.mjs';

const source = fileURLToPath(new URL('../../../', import.meta.url));

test('Lyra rejects Node 20 and Node 22 before 22.13 during runner preparation', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'apps/lyra/atlas.json')));
  for (const version of ['20.19.0','22.12.0'])
    assert.match(transferReason('lyra', manifest, {}, version), /Node 22\.13/);
  assert.equal(transferReason('lyra', manifest, {}, '22.13.0'), null);
});

test('Athena drains an admitted request even after the caller disconnects', async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let written = false;
  const server = waitingServer({ async applied() {
    entered.resolve();
    await release.promise;
    written = true;
    return true;
  } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const controller = new AbortController();
  const request = fetch(url + '/api/waiting/applied', { method: 'POST', signal: controller.signal,
    headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
  await entered.promise;
  controller.abort();
  await request;
  const drain = server.drain().then(() => assert.ok(written));
  await assert.rejects(fetch(url + '/api/health'));
  release.resolve();
  await drain;
});

test('the runner needs a drain receipt and a clean exit from the same child', async () => {
  const child = new EventEmitter();
  child.send = () => {};
  const crashed = drainChild(child);
  child.emit('exit', 0);
  await assert.rejects(crashed, /receipt/);
  const stuck = drainChild(child, 15);
  child.emit('message', { atlas: 'drained' });
  await assert.rejects(stuck, /Timed out/);
});

test('real Athena remains fenced across runner restart and another app keeps running', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-transfer-'));
  for (const rel of ['apps/athena', 'apps/echo-consumers.mjs', 'apps/dio', 'apps/hermes/lib/classify.mjs', 'packages/lib-ui'])
    fs.cpSync(path.join(source, rel), path.join(root, rel), { recursive: true });
  for (const name of ['athena', 'dio']) {
    const file = path.join(root, 'apps', name, 'atlas.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    manifest.port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    manifest.env = { ...manifest.env, HERMES_URL: 'http://127.0.0.1:1', HESTIA_URL: 'http://127.0.0.1:1', MNEMO_URL: 'http://127.0.0.1:1' };
    fs.writeFileSync(file, JSON.stringify(manifest));
  }
  const options = { repo: root, names: ['athena', 'dio'], logDir: root, stateFile: path.join(root, 'timers.json'),
    dataFor: name => path.join(root, 'data', name) };
  let runner = createRunner(options);
  t.after(async () => {
    await runner.stopAll();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await runner.init();
  for (let i = 0; i < 200 && !runner.transfer.inspect('athena').supported; i++) await delay(50);
  const state = runner.transfer.inspect('athena');
  assert.ok(state.running && state.supported, state.reason);
  const unrelated = runner.list().find(row => row.name === 'dio').pid;
  assert.throws(() => runner.transfer.fence('dio'), /verified drain/);
  runner.transfer.fence('athena');
  await runner.transfer.quiesce('athena');
  await runner.restart('athena');
  assert.equal(runner.transfer.inspect('athena').running, false);
  assert.equal(runner.list().find(row => row.name === 'dio').pid, unrelated);
  await runner.stopAll();
  runner = createRunner(options);
  await runner.init();
  assert.equal(runner.transfer.inspect('athena').running, false);
  await assert.rejects(runner.add('athena'), /fenced/);
  await runner.transfer.activate('athena');
  assert.equal(await runner.health('athena'), true);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'apps/athena/atlas.json')));
  assert.match(transferReason('athena', manifest, { ATHENA_WORKFLOWS: '/external' }), /external/);
});
