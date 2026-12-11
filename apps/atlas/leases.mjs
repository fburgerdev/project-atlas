// Repo leases: who may work in which repo right now (step 4 of docs/data.md).
//
// Atlas keeps one table of editing rights for every repo an app works in (Hestia's threads,
// its brain update, later Atlas's own jobs). A lease is
//   { id, repo: 'owner/name', holder: { app, id, label }, kind: 'shared' | 'exclusive',
//     path, since, lastSeen, state: 'held' | 'waiting', seq }
// The rules are Hestia's lock (apps/hestia/server/repos.js), moved here:
// - many shared leases on a repo at once;
// - an exclusive one only when nobody else holds the repo, and while one waits, no new shared
//   one is granted (first come, first served, so nobody starves);
// - the vault (fburgerdev/brain) takes one lease at a time: every lease on it acts exclusive;
// - a holder renews every 30 s; a lease not renewed for 2 minutes expires, held or waiting,
//   so a crashed holder never blocks a repo.
// The same holder asking again for the same repo gets its own lease back (after a restart of
// the holder, it does not wait behind itself).
//
// The rules are pure functions on a plain state ({ seq, leases }); createLeases() keeps the
// state in leases.json in Atlas's data folder (never in the data repo) and leaseRoute() is the
// HTTP API server.mjs mounts under /api/leases. Worktrees and the merge queue stay in Hestia
// for now.

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const RENEW_MS = 30_000;
export const TTL_MS = 120_000;
export const SOLO = ['fburgerdev/brain'];

const key = (repo) => String(repo || '').toLowerCase();
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export const emptyState = () => ({ seq: 0, leases: [] });
export const isSolo = (repo, solo = SOLO) => solo.some((s) => key(s) === key(repo));

// What is wrong with a request, or '' when it is fine.
export function badRequest(req) {
  if (!req || typeof req !== 'object') return 'a lease request is an object';
  if (!REPO.test(String(req.repo || ''))) return 'repo must be owner/name';
  const h = req.holder;
  if (!h || typeof h !== 'object' || !String(h.app || '').trim() || !String(h.id || '').trim()) return 'holder needs an app and an id';
  if (req.kind !== undefined && req.kind !== 'shared' && req.kind !== 'exclusive') return "kind is 'shared' or 'exclusive'";
  return '';
}

const sameHolder = (a, b) => a.app === b.app && String(a.id) === String(b.id);
const onRepo = (state, repo) => state.leases.filter((l) => key(l.repo) === key(repo));
const heldOn = (state, repo) => onRepo(state, repo).filter((l) => l.state === 'held');
const waitingOn = (state, repo) => onRepo(state, repo).filter((l) => l.state === 'waiting').sort((a, b) => a.seq - b.seq);
const grantable = (held, kind) => (kind === 'exclusive' ? held.length === 0 : !held.some((l) => l.kind === 'exclusive'));

// Hands the repo on from the front of its queue: every shared one in a row, or one exclusive.
function promote(state, repo, now) {
  const held = heldOn(state, repo);
  let changed = false;
  for (const w of waitingOn(state, repo)) {
    if (!grantable(held, w.kind)) break;
    w.state = 'held';
    w.since = now;
    held.push(w);
    changed = true;
  }
  return changed;
}

// The answer for one lease: granted, or queued with its place (1 = next).
export function answer(state, lease) {
  if (lease.state === 'held') return { id: lease.id, granted: true, queued: false, kind: lease.kind, lease: { ...lease } };
  const position = waitingOn(state, lease.repo).findIndex((l) => l.id === lease.id) + 1;
  return { id: lease.id, granted: false, queued: true, position, kind: lease.kind, lease: { ...lease } };
}

// Drops every lease not renewed within the TTL; returns the dropped ones.
export function expire(state, now, { ttlMs = TTL_MS } = {}) {
  const gone = state.leases.filter((l) => now - l.lastSeen > ttlMs);
  if (!gone.length) return [];
  state.leases = state.leases.filter((l) => !gone.includes(l));
  for (const repo of new Set(gone.map((l) => key(l.repo)))) promote(state, repo, now);
  return gone;
}

// Asks for a lease. Returns answer().
export function ask(state, req, now, { solo = SOLO, ttlMs = TTL_MS, newId = randomUUID } = {}) {
  const bad = badRequest(req);
  if (bad) throw new Error(bad);
  expire(state, now, { ttlMs });
  const kind = isSolo(req.repo, solo) ? 'exclusive' : (req.kind || 'shared');
  const holder = { app: String(req.holder.app), id: String(req.holder.id), label: String(req.holder.label || req.holder.id).slice(0, 200) };
  const pathOf = req.path ? String(req.path).slice(0, 500) : '';
  const mine = onRepo(state, req.repo).find((l) => sameHolder(l.holder, holder));
  if (mine) {
    mine.lastSeen = now;
    mine.holder.label = holder.label;
    if (pathOf) mine.path = pathOf;
    if (mine.state === 'held' && (mine.kind === 'exclusive' || kind === 'shared')) return answer(state, mine);
    if (mine.state === 'waiting') {
      if (kind === 'exclusive') mine.kind = 'exclusive';
      promote(state, mine.repo, now);
      return answer(state, mine);
    }
    // Holds it shared and wants it alone: back into the queue like anyone else.
    state.leases = state.leases.filter((l) => l !== mine);
    promote(state, mine.repo, now);
  }
  state.seq += 1;
  const lease = { id: newId(), repo: String(req.repo), holder, kind, path: pathOf, since: now, lastSeen: now, state: 'waiting', seq: state.seq };
  state.leases.push(lease);
  promote(state, lease.repo, now);
  return answer(state, lease);
}

// Renews a lease (held or waiting). null when it is gone (expired, released): ask again.
export function renew(state, id, now, { ttlMs = TTL_MS, path: p = '' } = {}) {
  expire(state, now, { ttlMs });
  const lease = state.leases.find((l) => l.id === id);
  if (!lease) return null;
  lease.lastSeen = now;
  if (p) lease.path = String(p).slice(0, 500);
  promote(state, lease.repo, now);
  return answer(state, lease);
}

// Gives a lease back (or withdraws a waiting one). false when there was none.
export function release(state, id, now) {
  const lease = state.leases.find((l) => l.id === id);
  if (!lease) return false;
  state.leases = state.leases.filter((l) => l !== lease);
  promote(state, lease.repo, now);
  return true;
}

// Everything, by repo: who holds it, in which form, since when, and who waits.
export function view(state, now, { solo = SOLO } = {}) {
  const repos = [...new Set(state.leases.map((l) => key(l.repo)))].sort();
  const out = (l) => ({ id: l.id, holder: l.holder, kind: l.kind, path: l.path, since: new Date(l.since).toISOString(), lastSeen: new Date(l.lastSeen).toISOString() });
  return {
    at: new Date(now).toISOString(),
    repos: repos.map((k) => {
      const held = heldOn(state, k);
      return {
        repo: held[0]?.repo || waitingOn(state, k)[0]?.repo || k,
        solo: isSolo(k, solo),
        mode: held.some((l) => l.kind === 'exclusive') ? 'exclusive' : held.length ? 'shared' : '',
        held: held.sort((a, b) => a.since - b.since).map(out),
        waiting: waitingOn(state, k).map((l, i) => ({ ...out(l), position: i + 1 })),
      };
    }),
  };
}

// ---------- the table, kept in leases.json ----------

export function createLeases({ file, now = Date.now, ttlMs = TTL_MS, solo = SOLO, strict = false, log = () => {} } = {}) {
  let state = emptyState();
  if (file) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      if (strict && (!Array.isArray(raw?.leases) || raw.leases.some(l => !l?.id || !REPO.test(String(l.repo))))) throw new Error('Unreadable lease table');
      if (raw && Array.isArray(raw.leases)) state = { seq: Number(raw.seq) || 0, leases: raw.leases.filter((l) => l && l.id && REPO.test(String(l.repo))) };
    } catch (e) { if (strict && e.code !== 'ENOENT') throw e; }
  }
  const save = () => {
    if (!file) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
      renameSync(tmp, file);
    } catch (e) { if (strict) throw e; log('leases: could not save:', e.message); }
  };
  const opts = { ttlMs, solo };
  const changed = (fn) => { const before = JSON.stringify(state); const r = fn(); if (JSON.stringify(state) !== before) save(); return r; };
  return {
    ask: (req) => changed(() => ask(state, req, now(), opts)),
    renew: (id, extra = {}) => changed(() => renew(state, id, now(), { ...opts, ...extra })),
    release: (id) => changed(() => release(state, id, now())),
    sweep: () => changed(() => expire(state, now(), opts)),
    list: () => { changed(() => expire(state, now(), opts)); return view(state, now(), opts); },
    get state() { return state; },
  };
}

// ---------- the API: POST /api/leases, POST /api/leases/:id/renew, DELETE /api/leases/:id, GET /api/leases ----------

// Returns { code, body } for a request under /api/leases, or null when the path is not ours.
export function leaseRoute(table, method, p, body = {}) {
  if (p === '/api/leases' && method === 'GET') return { code: 200, body: table.list() };
  if (p === '/api/leases' && method === 'POST') {
    const bad = badRequest(body);
    if (bad) return { code: 400, body: { error: bad } };
    return { code: 200, body: table.ask(body) };
  }
  const renewM = /^\/api\/leases\/([A-Za-z0-9-]{1,64})\/renew$/.exec(p);
  if (renewM && method === 'POST') {
    const r = table.renew(renewM[1], { path: body?.path || '' });
    return r ? { code: 200, body: r } : { code: 404, body: { error: 'no such lease (expired or released): ask again' } };
  }
  const oneM = /^\/api\/leases\/([A-Za-z0-9-]{1,64})$/.exec(p);
  if (oneM && method === 'DELETE') return { code: 200, body: { ok: true, released: table.release(oneM[1]) } };
  if (p === '/api/leases' || p.startsWith('/api/leases/')) return { code: 404, body: { error: 'not found' } };
  return null;
}
