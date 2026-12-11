import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTransferCoordinator } from '../transfer-coordinator.mjs';
import { localDirectory } from '../discovery.mjs';

test('preflight, crash, lost acknowledgement, reverse transfer and delayed replay', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'atlas-handover-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nodes = {};
  const writers = new Set(['a']);
  let trip = 'preflight';
  const revision = '1'.repeat(40);
  let activation;
  function boot(device) {
    const peer = device === 'a' ? 'b' : 'a';
    nodes[device] = createTransferCoordinator({
      file: path.join(root, device + '.json'), device: () => device, peers: () => [peer],
      async preflight(app, role) {
        assert.equal(app, 'demo');
        if (role === 'target' && trip === 'preflight') throw new Error('missing connection');
        assert.equal(writers.has(device), role === 'source');
      },
      async stop() { writers.delete(device); },
      async publish() { assert.equal(writers.size, 0); return revision; },
      async apply() { if (trip === 'apply') throw new Error('fetch failed'); },
      async start() { assert.equal(writers.size, 0); writers.add(device); },
      async request(to, op, record) {
        if (trip === 'offline') throw new Error('device unreachable');
        if (op === 'activate' && device === 'a') activation = { ...record };
        const ack = await nodes[to].receive(device, op, record);
        if (op === 'activate' && trip === 'ack') throw new Error('lost acknowledgement');
        return ack;
      },
    });
  }
  boot('a'); boot('b');
  await assert.rejects(nodes.a.move('demo', 'b'), /connection/);
  const id = nodes.a.records().demo.id;
  assert.ok(writers.has('a'));
  trip = 'offline';
  await assert.rejects(nodes.a.move('demo', 'b', id), /unreachable/);
  assert.deepEqual([...writers], ['a']);
  await assert.rejects(nodes.a.move('demo', 'b'), /already has a handover/);
  trip = 'apply';
  await assert.rejects(nodes.a.move('demo', 'b', id), /fetch/);
  assert.equal(writers.size, 0);
  boot('a'); boot('b');
  assert.equal(nodes.a.permitsRun('demo'), false);
  assert.equal(nodes.a.permitsRun('unrelated'), true);
  trip = 'ack';
  await assert.rejects(nodes.a.move('demo', 'b', id), /acknowledgement/);
  assert.deepEqual([...writers], ['b']);
  trip = '';
  boot('a'); boot('b');
  assert.equal((await nodes.a.move('demo', 'b', id)).phase, 'away');
  await nodes.b.move('demo', 'a');
  assert.deepEqual([...writers], ['a']);
  assert.equal((await nodes.b.receive('a', 'activate', activation)).active, false);
  assert.equal(nodes.b.permitsRun('demo'), false);
  await assert.rejects(nodes.b.receive('unknown', 'activate', activation));
  await nodes.a.move('demo', 'b');
  assert.deepEqual([...writers], ['b']);
});

test('discovery withdraws local URLs during transfer and publishes only assigned peer endpoints', () => {
  const registry = { apps: [{ id: 'demo', installs: [{ device: 'a', url: 'http://localhost:4080' }] }] };
  const lookup = (phase, urls = {}) => localDirectory(registry, 'a', 4700, { demo: { phase, to: 'b' } }, urls);
  assert.equal(lookup('checking').demo, 'http://localhost:4080/');
  assert.equal(lookup('publishing').demo, undefined);
  assert.equal(lookup('away').demo, undefined);
  assert.equal(lookup('away', { b: { demo: 'https://b.test:4080' } }).demo, 'https://b.test:4080/');
});
