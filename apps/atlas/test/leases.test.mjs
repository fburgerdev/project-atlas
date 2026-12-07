import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { emptyState, ask, renew, release, expire, view, createLeases, leaseRoute, badRequest, TTL_MS } from '../leases.mjs';

let n = 0;
const ids = { newId: () => `l${++n}` };
const req = (repo, id, kind = 'shared', app = 'hestia') => ({ repo, holder: { app, id, label: `thread ${id}` }, kind, path: `/w/${id}` });

test('many shared leases on a repo at once', () => {
  const s = emptyState();
  assert.equal(ask(s, req('fburgerdev/app', 'a'), 0, ids).granted, true);
  assert.equal(ask(s, req('fburgerdev/app', 'b'), 0, ids).granted, true);
  const v = view(s, 0);
  assert.equal(v.repos[0].mode, 'shared');
  assert.equal(v.repos[0].held.length, 2);
});

test('an exclusive one waits for the holders, and no new shared one passes it', () => {
  const s = emptyState();
  const a = ask(s, req('o/r', 'a'), 0, ids);
  const x = ask(s, req('o/r', 'x', 'exclusive'), 1, ids);
  assert.equal(x.queued, true);
  assert.equal(x.position, 1);
  const b = ask(s, req('o/r', 'b'), 2, ids);
  assert.equal(b.queued, true, 'a shared one waits behind the waiting exclusive one');
  assert.equal(b.position, 2);
  release(s, a.id, 3);
  assert.equal(renew(s, x.id, 4).granted, true);
  assert.equal(renew(s, b.id, 4).granted, false);
  release(s, x.id, 5);
  assert.equal(renew(s, b.id, 6).granted, true);
});

test('an exclusive one is granted at once on a free repo, and keeps everyone out', () => {
  const s = emptyState();
  assert.equal(ask(s, req('o/r', 'x', 'exclusive'), 0, ids).granted, true);
  assert.equal(ask(s, req('o/r', 'a'), 0, ids).queued, true);
  assert.equal(ask(s, req('o/r', 'y', 'exclusive'), 0, ids).queued, true);
  assert.equal(view(s, 0).repos[0].mode, 'exclusive');
});

test('the vault takes one lease at a time, whatever was asked', () => {
  const s = emptyState();
  const a = ask(s, req('fburgerdev/brain', 'a'), 0, ids);
  assert.equal(a.granted, true);
  assert.equal(a.kind, 'exclusive');
  const b = ask(s, req('FBurgerdev/Brain', 'job:brain update', 'shared'), 0, ids);
  assert.equal(b.queued, true);
  release(s, a.id, 1);
  assert.equal(renew(s, b.id, 2).granted, true);
  assert.equal(view(s, 2).repos[0].solo, true);
});

test('leases not renewed for two minutes expire, held or waiting, and the next one gets the repo', () => {
  const s = emptyState();
  const a = ask(s, req('o/r', 'a', 'exclusive'), 0, ids);
  const b = ask(s, req('o/r', 'b', 'exclusive'), 0, ids);
  assert.equal(b.queued, true);
  renew(s, b.id, 90_000); // b keeps renewing, a crashed
  assert.equal(renew(s, b.id, TTL_MS + 1).granted, true);
  assert.equal(renew(s, a.id, TTL_MS + 2), null);
  // a waiting one that stops renewing no longer blocks the shared ones behind it
  const s2 = emptyState();
  const h = ask(s2, req('o/r', 'h'), 0, ids);
  ask(s2, req('o/r', 'x', 'exclusive'), 0, ids);
  const c = ask(s2, req('o/r', 'c'), 0, ids);
  renew(s2, h.id, 100_000); renew(s2, c.id, 100_000);
  assert.equal(expire(s2, 130_000).length, 1);
  assert.equal(renew(s2, c.id, 130_000).granted, true);
});

test('the same holder asking again gets its own lease back; shared to exclusive queues again', () => {
  const s = emptyState();
  const a = ask(s, req('o/r', 'a'), 0, ids);
  const again = ask(s, req('o/r', 'a'), 5, ids);
  assert.equal(again.id, a.id);
  assert.equal(again.granted, true);
  ask(s, req('o/r', 'b'), 6, ids);
  const up = ask(s, req('o/r', 'a', 'exclusive'), 7, ids);
  assert.notEqual(up.id, a.id);
  assert.equal(up.queued, true);
  assert.equal(s.leases.filter((l) => l.holder.id === 'a').length, 1);
  // another app with the same id is another holder
  assert.notEqual(ask(s, req('o/r', 'a', 'shared', 'atlas'), 8, ids).id, up.id);
});

test('releasing hands the repo on; an unknown lease is no error', () => {
  const s = emptyState();
  const a = ask(s, req('o/r', 'a', 'exclusive'), 0, ids);
  const b = ask(s, req('o/r', 'b'), 0, ids);
  const c = ask(s, req('o/r', 'c'), 0, ids);
  assert.equal(release(s, a.id, 1), true);
  assert.equal(renew(s, b.id, 1).granted, true);
  assert.equal(renew(s, c.id, 1).granted, true, 'every shared one in a row');
  assert.equal(release(s, 'nope', 1), false);
});

test('requests are checked', () => {
  assert.match(badRequest({ repo: 'nope', holder: { app: 'x', id: '1' } }), /owner\/name/);
  assert.match(badRequest({ repo: 'o/r', holder: { app: 'x' } }), /holder/);
  assert.match(badRequest({ repo: 'o/r', holder: { app: 'x', id: 1 }, kind: 'both' }), /kind/);
  assert.equal(badRequest({ repo: 'o/r', holder: { app: 'x', id: 1 } }), '');
});

test('the table keeps its leases in leases.json across a restart, and the API answers', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'atlas-leases-'));
  const file = path.join(dir, 'leases.json');
  let t = 1000;
  const table = createLeases({ file, now: () => t });
  const got = leaseRoute(table, 'POST', '/api/leases', req('o/r', 'a', 'exclusive'));
  assert.equal(got.code, 200);
  assert.equal(got.body.granted, true);
  const waits = leaseRoute(table, 'POST', '/api/leases', req('o/r', 'b'));
  assert.equal(waits.body.queued, true);
  assert.equal(waits.body.position, 1);
  assert.ok(existsSync(file));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).leases.length, 2);

  const again = createLeases({ file, now: () => t });
  const list = leaseRoute(again, 'GET', '/api/leases').body;
  assert.equal(list.repos[0].held[0].holder.label, 'thread a');
  assert.equal(list.repos[0].waiting[0].position, 1);

  t += 10_000;
  assert.equal(leaseRoute(again, 'POST', `/api/leases/${got.body.id}/renew`, {}).body.granted, true);
  assert.equal(leaseRoute(again, 'DELETE', `/api/leases/${got.body.id}`).body.released, true);
  assert.equal(leaseRoute(again, 'POST', `/api/leases/${waits.body.id}/renew`, {}).body.granted, true);
  assert.equal(leaseRoute(again, 'POST', '/api/leases/zzz/renew', {}).code, 404);
  assert.equal(leaseRoute(again, 'POST', '/api/leases', { repo: 'x' }).code, 400);
  assert.equal(leaseRoute(again, 'GET', '/api/data'), null);
  t += TTL_MS + 1;
  assert.equal(leaseRoute(again, 'GET', '/api/leases').body.repos.length, 0);
});
