// Hestia's lock asks Atlas for a lease (server/atlaslease.js), against a fake Atlas that runs
// Atlas's own lease table (apps/atlas/leases.mjs) on a free port. Atlas's answer is binding
// while it answers; when it is down or hangs, the lock works on its own, as before.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquire, release, holders, jobHolder, park, onGranted, openFor, create } from '../server/repos.js';
import * as atlas from '../server/atlaslease.js';
import { createLeases, leaseRoute } from '../../atlas/leases.mjs';
import { until } from './helpers.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const servers = new Set();
test.afterEach(async () => {
  onGranted(null);
  atlas.stop();
  await Promise.all([...servers].map(close));
});

// A fake Atlas: the real lease rules, and a switch to make it hang.
function fakeAtlas(port = 0) {
  const table = createLeases({});
  const f = { table, hang: false, server: null, url: '', director: { active: true, device: 'pi', owner: 'pi', epoch: 0 } };
  f.server = http.createServer(async (req, res) => {
    if (f.hang) return; // never answers
    if (req.url === '/api/director') { res.end(JSON.stringify(f.director)); return; }
    let s = '';
    for await (const c of req) s += c;
    const r = leaseRoute(table, req.method, new URL(req.url, 'http://x').pathname, s ? JSON.parse(s) : {});
    res.writeHead(r?.code || 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r?.body || {}));
  });
  servers.add(f);
  return new Promise((done) => f.server.listen(port, '127.0.0.1', () => { f.url = `http://127.0.0.1:${f.server.address().port}`; done(f); }));
}
const close = (f) => new Promise((r) => { servers.delete(f); f.server.closeAllConnections?.(); f.server.close(() => r()); });
const heldAt = (f, repo) => (f.table.list().repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase())?.held || []);
const waitingAt = (f, repo) => (f.table.list().repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase())?.waiting || []);
const other = (f, repo, kind = 'exclusive') => f.table.ask({ repo, holder: { app: 'other', id: 'x', label: 'someone else' }, kind });

async function connect(f, extra = {}) {
  atlas.start({}, { enabled: true, url: f.url, timeoutMs: 5000, renewMs: 200, pollMs: 40, ...extra });
  await until(() => atlas.isUp(), 'the client sees Atlas', 5000);
}

test('off in tests by default: the lock is what it always was, synchronously', async () => {
  atlas.start({});
  assert.equal(atlas.active(), false);
  const a = jobHolder('plain');
  const p = acquire('o/plain', a, { mode: 'shared' });
  assert.deepEqual(holders('o/plain'), [a], 'taken in the same tick');
  assert.equal(await p, true);
  release('o/plain', a);
  atlas.stop();
});

test('Atlas grants: Hestia holds the repo and Atlas shows the lease; released on both sides', async () => {
  const f = await fakeAtlas();
  await connect(f);
  const a = jobHolder('granted');
  assert.equal(await acquire('o/one', a, { mode: 'shared' }), true);
  assert.deepEqual(holders('o/one'), [a]);
  const lease = heldAt(f, 'o/one');
  assert.equal(lease.length, 1);
  assert.equal(lease[0].holder.app, 'hestia');
  assert.equal(lease[0].holder.id, a);
  assert.equal(lease[0].kind, 'shared');
  // renewed by the heartbeat
  const seen = lease[0].lastSeen;
  await until(() => heldAt(f, 'o/one')[0]?.lastSeen !== seen, 'the lease is renewed', 5000);
  release('o/one', a);
  await until(() => heldAt(f, 'o/one').length === 0, 'the lease is given back', 5000);
  atlas.stop();
  await close(f);
});

test('Atlas queues: the thread waits as for its own lock, and goes in once Atlas grants', async () => {
  const f = await fakeAtlas();
  await connect(f);
  const x = other(f, 'o/two');
  assert.equal(x.granted, true);
  const b = jobHolder('waits');
  // Without waiting: refused, and nothing is left waiting at Atlas.
  assert.equal(await acquire('o/two', b, { wait: false, mode: 'shared' }), false);
  assert.deepEqual(holders('o/two'), []);
  await until(() => waitingAt(f, 'o/two').length === 0, 'the asked lease is withdrawn', 5000);
  // Giving up after its time: out of Atlas's queue too.
  assert.equal(await acquire('o/two', jobHolder('gives up'), { timeoutMs: 200, mode: 'shared' }), false);
  await until(() => waitingAt(f, 'o/two').length === 0, 'the waiting lease is withdrawn', 5000);
  // Waiting: in once the other holder lets go.
  let got = null;
  acquire('o/two', b, { mode: 'shared' }).then((v) => { got = v; });
  await until(() => waitingAt(f, 'o/two').length === 1, 'Hestia waits at Atlas', 5000);
  await sleep(150);
  assert.equal(got, null, 'still waiting');
  assert.deepEqual(holders('o/two'), []);
  // Another of Hestia's own requests queues behind it, as in the local lock.
  let second = null;
  acquire('o/two', jobHolder('behind'), { mode: 'shared' }).then((v) => { second = v; });
  f.table.release(x.id);
  await until(() => got === true, 'granted after the other let go', 5000);
  await until(() => second === true, 'the one behind it too (both shared)', 5000);
  assert.deepEqual(holders('o/two').sort(), [b, jobHolder('behind')].sort());
  assert.equal(heldAt(f, 'o/two').length, 2);
  release('o/two', b);
  release('o/two', jobHolder('behind'));
  atlas.stop();
  await close(f);
});

test('the vault: one at a time at Atlas, also against another app', async () => {
  const f = await fakeAtlas();
  await connect(f);
  const x = other(f, 'fburgerdev/brain', 'shared');
  const job = jobHolder('brain update');
  let got = null;
  acquire('fburgerdev/brain', job).then((v) => { got = v; });
  await until(() => waitingAt(f, 'fburgerdev/brain').length === 1, 'the brain update waits at Atlas', 5000);
  assert.equal(got, null);
  f.table.release(x.id);
  await until(() => got === true, 'the brain update holds the vault', 5000);
  assert.equal(heldAt(f, 'fburgerdev/brain')[0].kind, 'exclusive');
  release('fburgerdev/brain', job);
  atlas.stop();
  await close(f);
});

test('Atlas down: no wait, the lock alone, logged once; registered when Atlas is back', async () => {
  const f = await fakeAtlas();
  await connect(f);
  const port = new URL(f.url).port;
  await close(f);
  const a = jobHolder('down');
  assert.equal(await acquire('o/three', a, { mode: 'exclusive' }), true, 'Atlas gone: the lock grants');
  assert.equal(atlas.isUp(), false);
  // From now on synchronous, exactly as before.
  const b = jobHolder('down2');
  const p = acquire('o/four', b, { mode: 'shared' });
  assert.deepEqual(holders('o/four'), [b]);
  assert.equal(await p, true);
  // Atlas comes back on the same port: what is held is registered there.
  const g = await fakeAtlas(Number(port));
  await atlas.beat();
  assert.equal(atlas.isUp(), true);
  assert.equal(heldAt(g, 'o/three')[0]?.holder.id, a);
  assert.equal(heldAt(g, 'o/four')[0]?.holder.id, b);
  release('o/three', a);
  release('o/four', b);
  atlas.stop();
  await close(g);
});

test('Atlas hangs: after 2 s at most (here 300 ms) the lock goes on alone', async () => {
  const f = await fakeAtlas();
  await connect(f, { timeoutMs: 300 });
  f.hang = true;
  const a = jobHolder('hang');
  const t0 = Date.now();
  assert.equal(await acquire('o/five', a, { mode: 'shared' }), true);
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(atlas.isUp(), false);
  release('o/five', a);
  atlas.stop();
  await close(f);
});

test('Atlas falls silent while a thread waits there: the lock hands the repo on alone', async () => {
  const f = await fakeAtlas();
  await connect(f, { timeoutMs: 300 });
  other(f, 'o/six');
  const a = jobHolder('silent');
  let got = null;
  acquire('o/six', a, { mode: 'shared' }).then((v) => { got = v; });
  await until(() => waitingAt(f, 'o/six').length === 1, 'waits at Atlas', 5000);
  f.hang = true;
  await until(() => got === true, 'goes on alone', 5000);
  release('o/six', a);
  atlas.stop();
  await close(f);
});

test('a parked turn waiting at Atlas is started the moment Atlas grants it', async () => {
  const f = await fakeAtlas();
  await connect(f);
  const x = other(f, 'o/seven');
  const started = [];
  onGranted((full, id) => { started.push([full, id]); return true; });
  const a = jobHolder('parked');
  park('o/seven', a, 'exclusive');
  await until(() => waitingAt(f, 'o/seven').length === 1, 'the parked turn waits at Atlas', 5000);
  assert.deepEqual(started, []);
  f.table.release(x.id);
  await until(() => started.length === 1, 'started once Atlas grants', 5000);
  assert.deepEqual(started[0], ['o/seven', a]);
  assert.deepEqual(holders('o/seven'), [a]);
  assert.equal(await acquire('o/seven', a, { mode: 'exclusive' }), true, 'its turn finds the repo held');
  release('o/seven', a);
  await until(() => heldAt(f, 'o/seven').length === 0, 'given back', 5000);
  onGranted(null);
  atlas.stop();
  await close(f);
});

test('paired Hestia denies new grants and execution when disconnected', async () => {
  const f = await fakeAtlas();
  await connect(f, { multiDevice: true, timeoutMs: 120 });
  const repo = 'o/paired';
  const id = jobHolder('paired');
  assert.equal(await acquire(repo, id), true);
  await atlas.assertLease(repo, id);
  f.hang = true;
  await assert.rejects(atlas.assertLease(repo, id), /current lease/);
  assert.equal(await acquire('o/fresh', jobHolder('fresh'), { wait: false }), false);
  let ran = false;
  await assert.rejects(atlas.withRepoLease(repo, id, 'exclusive', () => { ran = true; }));
  assert.equal(ran, false);
  release(repo, id);
});

test('a stale grant cannot be replaced by the heartbeat or used by its former holder', async () => {
  const f = await fakeAtlas();
  await connect(f, { multiDevice: true });
  const repo = 'o/stale';
  const id = jobHolder('stale');
  assert.equal(await acquire(repo, id), true);
  f.table.release(heldAt(f, repo)[0].id);
  await atlas.beat();
  await assert.rejects(acquire(repo, id), /current lease/);
  await assert.rejects(openFor(id, repo), /current lease/);
  assert.equal(heldAt(f, repo).length, 0);
  release(repo, id);
});

test('a change of director or epoch fences a grant even if Atlas still lists it', async () => {
  const f = await fakeAtlas();
  await connect(f, { multiDevice: true });
  const repo = 'o/transfer';
  const id = jobHolder('transfer');
  assert.equal(await acquire(repo, id), true);
  f.director.active = false;
  await assert.rejects(create('denied'), /could not grant/);
  await assert.rejects(atlas.assertLease(repo, id), /current lease/);
  assert.equal(await acquire('o/inactive', id, { wait: false }), false);
  f.director.active = true;
  f.director.epoch++;
  await assert.rejects(atlas.assertLease(repo, id), /current lease/);
  release(repo, id);
});

test('disconnecting a paired device with a queued lease never grants it locally', async () => {
  const f = await fakeAtlas();
  await connect(f, { multiDevice: true, timeoutMs: 120 });
  const repo = 'o/queued-disconnect';
  other(f, repo);
  const id = jobHolder('queued-disconnect');
  const result = acquire(repo, id, { timeoutMs: 600 });
  await until(() => waitingAt(f, repo).length === 1, 'queued at Atlas', 5000);
  f.hang = true;
  assert.equal(await result, false);
  assert.deepEqual(holders(repo), []);
});

test('short repo operations recheck their grant before publication', async () => {
  const f = await fakeAtlas();
  await connect(f, { multiDevice: true });
  const repo = 'o/publication';
  let published = false;
  await assert.rejects(atlas.withRepoLease(repo, null, 'shared', async check => {
    f.table.release(heldAt(f, repo)[0].id);
    await check();
    published = true;
  }), /current lease/);
  assert.equal(published, false);
});

test('pairing fences an already running standalone client, including when Atlas was disabled', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hestia-pairing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const atlasConfigFile = path.join(dir, 'config.json');
  atlas.start({}, { enabled: false, atlasConfigFile, fetch: async () => { throw Error('offline'); } });
  const repo = 'o/enroll';
  const id = jobHolder('enroll');
  assert.equal(await acquire(repo, id), true);
  fs.writeFileSync(atlasConfigFile, JSON.stringify({ director: { peers: ['pi'] } }));
  await assert.rejects(openFor(id, repo), /current lease/);
  assert.equal(await acquire('o/fresh-enroll', id, { wait: false }), false);
  assert.equal(fs.existsSync(path.join(dir, 'director-paired')), false);
  assert.ok(fs.existsSync(path.join(dir, 'director-paired.hestia')));
  release(repo, id);
});

test('a live paired status survives a cold restart without Atlas, config or environment flags', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hestia-durable-pairing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const atlasConfigFile = path.join(dir, 'config.json');
  const f = await fakeAtlas();
  f.director.paired = true;
  await connect(f, { atlasConfigFile });
  assert.ok(fs.existsSync(path.join(dir, 'director-paired.hestia')));
  assert.equal(fs.existsSync(path.join(dir, 'director-paired')), false);
  atlas.stop();
  await close(f);
  atlas.start({}, { enabled: false, atlasConfigFile, fetch: async () => { throw Error('offline'); } });
  assert.equal(atlas.requiresAuthority(), true);
  assert.equal(await acquire('o/cold', jobHolder('cold'), { wait: false }), false);
});
