import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { appRouting } from '../app-routing.mjs';
import { appOwnerLedger, appOwnership, initialAppOwners } from '../app-ownership.mjs';
import { createAppIntegration } from '../app-integration.mjs';

test('paired integration sends install and health receipts to the current director', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atlas-app-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const registry = { apps: [{ id: 'legacy', path: 'apps/athena', installs: [{ device: 'a' }] },
    { id: 'echo', path: 'apps/lyra', installs: [{ device: 'a' }] },
    { id: 'other', installs: [{ device: 'a' }, { device: 'b' }] }] };
  const ledger = appOwnerLedger(path.join(dir, 'owners.json'));
  ledger.initialize(initialAppOwners(registry, {}));
  assert.deepEqual(ledger.snapshot().owners, { athena: 'a' });
  let director = 'a';
  const devices = {};
  for (const id of ['a','b']) {
    const other = id === 'a' ? 'b' : 'a';
    devices[id] = createAppIntegration({ device: () => id, registry: () => registry,
      ledger, peerServices: {}, port: () => 4700, activating: new Set(), records: () => ({}),
      director: { status: () => ({ active: id === director, owner: director, peers: [other] }),
        run(fn) { assert.equal(id, director); return fn(); } },
      request: (target, op, body) => devices[target].receive(id, op, body) });
  }
  await assert.rejects(devices.b.install('athena'), /handover/);
  ledger.install('lyra', 'a'); // A pre-migration owner ledger.
  await assert.rejects(devices.b.install('lyra'), /peer handover/);
  assert.equal(await devices.b.canLaunch('athena'), false);
  director = 'b';
  assert.equal(await devices.a.canLaunch('athena'), true);
  const grant = { app: 'athena', from: 'a', to: 'b', id: randomUUID() };
  await assert.rejects(devices.a.ownership.publishOwner(grant), /receipt/);
  await devices.b.ownership.publishOwner(grant);
  assert.equal(await devices.a.canLaunch('athena'), false);
  assert.equal(await devices.b.canLaunch('athena'), true);
  director = 'a';
  assert.deepEqual(await devices.b.readOwners(), { athena: 'b' });
});

test('both local addresses follow the recorded owner, preserve a streamed request, and fail closed offline', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atlas-routes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'owners.json');
  const ledger = appOwnerLedger(file);
  ledger.initialize({ athena: 'a' });
  let available = true;
  const owners = () => {
    if (!available) throw new Error('disconnected');
    return ledger.snapshot().owners;
  };
  const ownership = appOwnership({ device: () => 'b', readOwners: owners, compareAndMove: ledger.move });
  const addresses = {}, bases = {}, writes = [];
  async function serve(handler) {
    const server = http.createServer(handler).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    return server;
  }
  for (const id of ['a','b']) {
    const server = await serve(async (req, res) => {
      res.writeHead(201, { 'Content-Type': 'text/plain', 'X-Device': id });
      res.write(id);
      writes.push([id, req.method, req.url, req.headers.authorization]);
      for await (const chunk of req) res.write(chunk);
      res.end();
    });
    addresses[id] = 'http://127.0.0.1:' + server.address().port;
  }
  for (const id of ['a','b']) {
    const route = appRouting({ device: () => id, owners, registry: () => ({ apps: [{ id: 'athena',
      installs: Object.entries(addresses).map(([device, url]) => ({ device, url, local: true })) }] }),
      peerServices: { a: { athena: addresses.a }, b: { athena: addresses.b } }, port: () => server.address().port });
    const server = await serve(route.handle);
    bases[id] = (await route.directory()).apps.athena;
  }
  async function check(id, device) {
    const req = http.request(bases[id] + 'test?q=1', { method: 'PUT', headers: { authorization: 'Bearer fixture' } });
    const reply = once(req, 'response');
    req.write('first');
    const [res] = await reply;
    assert.equal(res.statusCode, 201);
    assert.equal(res.headers['x-device'], device);
    req.end('last');
    let data = '';
    for await (const chunk of res) data += chunk;
    assert.equal(data, device + 'firstlast');
    assert.deepEqual(writes.at(-1), [device, 'PUT', '/test?q=1', 'Bearer fixture']);
  }
  await check('a','a'); await check('b','a');
  const record = { app: 'athena', id: randomUUID(), from: 'a', to: 'b', phase: 'starting' };
  assert.equal(await ownership.canLaunch('athena', record, false), false);
  assert.equal(await ownership.canLaunch('athena', record, true), true);
  await ownership.publishOwner(record);
  await ownership.publishOwner(record);
  assert.equal(appOwnerLedger(file).snapshot().revision, 2);
  assert.throws(() => ledger.install('athena', 'a'), /handover/);
  await check('b','b'); await check('a','b');
  assert.equal((await fetch(bases.a + 'test', { headers: { 'x-atlas-athena': 'private' } })).status, 403);
  assert.equal((await fetch(bases.b + 'test', { headers: { 'x-forwarded-for': 'elsewhere' } })).status, 403);
  assert.equal((await fetch(bases.b + 'test', { headers: { 'x-atlas-routed': '1' } })).status, 403);
  await ownership.publishOwner({ ...record, id: randomUUID(), from: 'b', to: 'a' });
  await check('b','a');
  available = false;
  assert.equal((await fetch(bases.a + 'test', { method: 'POST' })).status, 503);
  assert.equal(writes.length, 5);
});
