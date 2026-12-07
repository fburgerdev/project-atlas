import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClientSync, compare, validName } from '../clientsync.mjs';

function home() {
  const dir = mkdtempSync(path.join(tmpdir(), 'atlas-sync-'));
  const folderFor = (app) => { const f = path.join(dir, 'apps', app); mkdirSync(f, { recursive: true }); return f; };
  return { dir, sync: createClientSync({ dir, folderFor }) };
}

async function serve(sync) {
  const server = http.createServer((req, res) => sync.handle(req, res, new URL(req.url, 'http://x').pathname));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/sync`;
  const call = async (method, p, body, raw = false) => {
    const r = await fetch(base + p, { method, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  };
  return { call, close: () => new Promise((r) => server.close(r)) };
}

test('the newer item wins, and a losing PUT gets the winner back', () => {
  const { dir, sync } = home();
  const a = sync.put('odysseus', 'space', 's1', { updatedAt: 100, device: 'laptop', data: { name: 'Home' } });
  assert.equal(a.accepted, true);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'apps/odysseus/items/space/s1.json'), 'utf8')).data, { name: 'Home' });

  const older = sync.put('odysseus', 'space', 's1', { updatedAt: 50, device: 'phone', data: { name: 'Old' } });
  assert.equal(older.accepted, false);
  assert.equal(older.item.data.name, 'Home');
  assert.equal(older.item.device, 'laptop');

  const newer = sync.put('odysseus', 'space', 's1', { updatedAt: 200, device: 'phone', data: { name: 'Zuhause' } });
  assert.equal(newer.accepted, true);
  assert.equal(sync.readItem('odysseus', 'space', 's1').data.name, 'Zuhause');

  // The same version again is fine and changes nothing.
  assert.equal(sync.put('odysseus', 'space', 's1', { updatedAt: 200, device: 'phone', data: { name: 'Zuhause' } }).accepted, true);
  // A tie in time goes to the larger device name, the same answer on every side.
  assert.ok(compare({ updatedAt: 1, device: 'phone' }, { updatedAt: 1, device: 'laptop' }) > 0);
  assert.equal(sync.put('odysseus', 'space', 's1', { updatedAt: 200, device: 'laptop', data: { name: 'Tie' } }).accepted, false);
});

test('a delete is a tombstone: it beats an older edit and loses to a newer one', () => {
  const { sync } = home();
  sync.put('odysseus', 'space', 's2', { updatedAt: 100, device: 'laptop', data: { name: 'Work' } });
  const del = sync.put('odysseus', 'space', 's2', { updatedAt: 300, device: 'laptop', deleted: true });
  assert.equal(del.accepted, true);
  assert.deepEqual({ deleted: del.item.deleted, data: del.item.data }, { deleted: true, data: null });

  const late = sync.put('odysseus', 'space', 's2', { updatedAt: 200, device: 'phone', data: { name: 'Work, renamed offline' } });
  assert.equal(late.accepted, false);
  assert.equal(late.item.deleted, true);

  const m = sync.manifest('odysseus');
  assert.deepEqual(m.items, [{ kind: 'space', id: 's2', updatedAt: 300, device: 'laptop', deleted: true }]);

  const revived = sync.put('odysseus', 'space', 's2', { updatedAt: 400, device: 'phone', data: { name: 'Work again' } });
  assert.equal(revived.accepted, true);
  assert.equal(sync.readItem('odysseus', 'space', 's2').deleted, false);
});

test('device-local files are stored as sent and never merged; items replace the old files', async () => {
  const { dir, sync } = home();
  mkdirSync(path.join(dir, 'apps/odysseus'), { recursive: true });
  for (const f of ['state.json', 'history.json', 'logins.age', 'keep.txt']) writeFileSync(path.join(dir, 'apps/odysseus', f), 'old');
  const s = await serve(sync);
  try {
    assert.equal((await s.call('PUT', '/odysseus/devices/laptop/session.json', '{"tabs":1}', true)).status, 200);
    assert.equal((await s.call('PUT', '/odysseus/devices/phone/session.json', '{"tabs":2}', true)).status, 200);
    assert.equal((await s.call('PUT', '/odysseus/devices/laptop/session.json', '{"tabs":3}', true)).status, 200);
    assert.equal(readFileSync(path.join(dir, 'devices/laptop/odysseus/session.json'), 'utf8'), '{"tabs":3}');
    assert.equal(readFileSync(path.join(dir, 'devices/phone/odysseus/session.json'), 'utf8'), '{"tabs":2}');
    assert.equal((await s.call('GET', '/odysseus/devices/phone/session.json')).text, '{"tabs":2}');
    assert.deepEqual((await s.call('GET', '/odysseus/devices/laptop')).json, { files: ['session.json'] });
    // Device files are not items.
    assert.deepEqual((await s.call('GET', '/odysseus/manifest')).json.items, []);
    assert.ok(existsSync(path.join(dir, 'apps/odysseus/state.json')));

    const put = await s.call('PUT', '/odysseus/items/settings/main', { updatedAt: 5, device: 'laptop', data: { archiveAfterHours: 12 } });
    assert.equal(put.json.accepted, true);
    assert.deepEqual(readdirSync(path.join(dir, 'apps/odysseus')).sort(), ['items', 'keep.txt']);
    assert.equal((await s.call('GET', '/odysseus/items/settings/main')).json.data.archiveAfterHours, 12);
    assert.equal((await s.call('GET', '/odysseus/items/settings/other')).status, 404);

    const del = await s.call('DELETE', '/odysseus/items/settings/main?updatedAt=9&device=phone');
    assert.equal(del.json.accepted, true);
    assert.equal((await s.call('GET', '/odysseus/manifest')).json.items[0].deleted, true);
  } finally { await s.close(); }
});

test('names are checked strictly, so nothing reaches outside the folders', async () => {
  const { dir, sync } = home();
  for (const bad of ['..', '../x', 'a/b', 'a\\b', '.hidden', 'x..y', 'con', 'NUL.json', 'a.tmp', '', 'x'.repeat(121)]) assert.equal(validName(bad), false, bad);
  for (const good of ['s1', 'main', 'session.json', 'smk2x9a_b-c']) assert.equal(validName(good), true, good);
  const s = await serve(sync);
  try {
    assert.deepEqual((await s.call('GET', '/odysseus/manifest')).json, { app: 'odysseus', items: [] });
    const tries = [
      ['GET', '/..%2F..%2Fetc/manifest'],
      ['GET', '/Odysseus/manifest'],
      ['PUT', '/odysseus/items/space/..%2F..%2F..%2Fevil', { updatedAt: 1, device: 'laptop', data: 1 }],
      ['PUT', '/odysseus/items/..%2Fspace/x', { updatedAt: 1, device: 'laptop', data: 1 }],
      ['PUT', '/odysseus/items/space/x', { updatedAt: 1, device: '../laptop', data: 1 }],
      ['PUT', '/odysseus/items/space/x', { updatedAt: 'soon', device: 'laptop', data: 1 }],
      ['PUT', '/odysseus/items/space/x', { updatedAt: 1, device: 'laptop' }],
      ['PUT', '/odysseus/devices/..%2F..%2Fapps/x.json', 'x'],
      ['PUT', '/odysseus/devices/laptop/..%2F..%2F..%2Fapps%2Fatlas%2Fregistry.json', 'x'],
      ['PUT', '/odysseus/devices/laptop/.gitignore', 'x'],
    ];
    for (const [method, p, body] of tries) {
      const r = await s.call(method, p, body, typeof body === 'string');
      assert.equal(r.status, 400, `${method} ${p} -> ${r.status} ${r.text}`);
    }
    assert.equal((await s.call('PUT', '/odysseus/items/space/x/y', { updatedAt: 1, device: 'laptop', data: 1 })).status, 404);
    assert.deepEqual(readdirSync(dir).sort(), ['apps']);
    assert.deepEqual(readdirSync(path.join(dir, 'apps')), ['odysseus']);
    assert.equal(existsSync(path.join(dir, 'apps/odysseus/items')), false);
  } finally { await s.close(); }
});
