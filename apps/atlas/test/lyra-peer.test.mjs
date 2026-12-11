import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { lyraPeer } from '../lyra-peer.mjs';
import { reconcileLyraUnits } from '../director-readiness.mjs';
import { createTransferCoordinator } from '../transfer-coordinator.mjs';

test('equal Lyra peers checkpoint, recover a lost release and return with the old owner fenced', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-lyra-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const nodes = {}, running = new Set(), data = { a: 'first', b: '' };
  let record, online = true, credential = true, lost = false, releaseReply = true;
  function boot(device) {
    const other = device === 'a' ? 'b' : 'a';
    const peer = lyraPeer({
      file: path.join(root, device + '-grant'), device, initialOwner: 'a',
      read: async () => { if (!online) throw new Error('offline'); return record; },
      bootstrap: async () => record = { owner: device, epoch: 1, revision: 1 },
      publish: async () => record = { ...record, revision: 2, value: data[device] },
      release: async (old, move) => {
        assert.equal(running.size, 0);
        record = { owner: move.to, epoch: old.epoch + 1, transfer: move.id,
          revision: old.epoch + 2, value: data[device] };
        if (!releaseReply) { releaseReply = true; throw new Error('lost release'); }
        return record;
      },
      restore: async current => { data[device] = current.value; }, prepare() {},
      credentials() { if (device === 'b' && !credential) throw new Error('missing login'); },
      runtimeReady() {}, service() {}, canPublish: () => running.has(device),
    });
    const transfers = createTransferCoordinator({
      file: path.join(root, device + '-moves'), device: () => device, peers: () => [other],
      preflight: (_, role) => peer.preflight(role),
      stop: () => running.delete(device),
      publish: async (_, base, move) => (await peer.publishFinal(base, move)).revision,
      apply: (_, id, revision, move) => peer.receive(revision, move),
      start: async (_, id, move) => { await peer.activate(move); running.add(device); },
      request: async (target, op, msg) => {
        const ack = await nodes[target].transfers.receive(device, op, msg);
        if (op === 'activate' && lost) { lost = false; throw new Error('lost ack'); }
        return ack;
      },
    });
    nodes[device] = { peer, transfers };
  }
  boot('a'); boot('b');
  await nodes.a.peer.prepare(); await nodes.b.peer.prepare();
  running.add('a'); online = false;
  await assert.rejects(nodes.a.peer.tick(), /offline/);
  boot('a');
  assert.equal(nodes.a.peer.status().pending, true);
  assert.equal(nodes.b.peer.mayRun(), false);
  online = true; await nodes.a.peer.tick();
  credential = false;
  await assert.rejects(nodes.a.transfers.move('lyra', 'b'), /login/);
  assert.deepEqual([...running], ['a']);
  const retry = nodes.a.transfers.records().lyra.id;
  credential = true; releaseReply = false;
  await assert.rejects(nodes.a.transfers.move('lyra', 'b', retry), /lost release/);
  boot('a'); online = false;
  assert.equal(nodes.a.transfers.permitsRun('lyra'), false);
  online = true; lost = true;
  await assert.rejects(nodes.a.transfers.move('lyra', 'b', retry), /lost ack/);
  assert.deepEqual([...running], ['b']);
  await nodes.a.transfers.move('lyra', 'b', retry);
  data.b = 'second';
  await nodes.b.transfers.move('lyra', 'a', null, retry);
  assert.deepEqual([...running], ['a']);
  assert.equal(data.a, 'second');
  boot('b'); online = false;
  assert.equal(nodes.b.peer.mayRun(), false);
  assert.equal(nodes.b.transfers.permitsRun('lyra'), false);
});
test('preparation retires enabled timers and a restart-looping legacy Lyra before staging', async () => {
  const active = new Set(['app-music-ai-plays.timer','app-lyra.service']);
  const retired = [];
  const run = async (_, args) => {
    if (args[1] !== 'show') {
      assert.deepEqual(args.slice(1,3), ['disable','--now']);
      retired.push(args[3]); active.delete(args[3]); return {ok:true};
    }
    return {ok:true,out:active.has(args[2]) ? 'LoadState=loaded\nUnitFileState=enabled\nActiveState=activating'
      : 'LoadState=loaded\nUnitFileState=disabled\nActiveState=inactive'};
  };
  await assert.rejects(reconcileLyraUnits(run,false), /app-music-ai-plays.timer/);
  await reconcileLyraUnits(run,true);
  assert.deepEqual(retired,['app-music-ai-plays.timer','app-lyra.service']);
});
