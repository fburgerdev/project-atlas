// Atlas's repo leases, asked for by Hestia (step 4 of docs/data.md in project-atlas).
//
// Atlas keeps the editing rights for every repo on the machine (apps/atlas/leases.mjs). Hestia
// keeps its own lock underneath (repos.js, "the lock") and asks Atlas too, every time that lock
// would hand a repo to a thread or a job: Atlas's answer is binding when Atlas answers. A queued
// lease means the thread waits, exactly as when the repo is taken in Hestia; the client polls
// it every 2 s, and repos.js hands the repo on once Atlas grants it. Held leases are renewed
// every 30 s (Atlas drops one after 2 minutes without).
//
// Atlas down never stops Hestia: an ask that gets no answer within 2 s marks Atlas down (logged
// once), and while it is down repos.js does exactly what it did before Atlas existed. Every 30 s
// the client looks again; once Atlas answers, the repos held meanwhile are registered there
// (a lease Atlas would queue is withdrawn: that work is already running).
//
// Off in tests and fake mode, and with ATLAS_URL=off or `"atlas": false` in config.json.

import { log } from './config.js';

const DEFAULTS = { url: 'http://127.0.0.1:4700', timeoutMs: 2000, renewMs: 30_000, pollMs: 2000 };
let opts = { ...DEFAULTS };
let enabled = false;
let up = false;           // Atlas answered the last time it was asked
let saidDown = false;     // the "Atlas did not answer" line is logged once per outage
let timer = null;
let fetchFn = (...a) => globalThis.fetch(...a);
const held = new Map();   // `${repo}\n${holderId}` -> { repo, holder, kind, path, leaseId }
const watching = new Map(); // leaseId -> { onGranted, onDown, timer }

const refused = new Set(); // repos whose refusal was logged
const hkey = (repo, id) => `${String(repo).toLowerCase()}\n${id}`;

// Starts the client (index.js, through repos.initRepos). `cfg` is the app's config.
export function start(cfg = {}, override = {}) {
  stop();
  const env = process.env.ATLAS_URL;
  enabled = override.enabled ?? !(cfg.fake || process.env.NODE_TEST_CONTEXT || cfg.atlas === false || env === 'off');
  opts = { ...DEFAULTS, ...(typeof cfg.atlas === 'object' ? cfg.atlas : {}), ...(env && env !== 'off' ? { url: env } : {}), ...override };
  opts.url = String(opts.url).replace(/\/+$/, '');
  fetchFn = override.fetch || ((...a) => globalThis.fetch(...a));
  up = false;
  saidDown = false;
  if (!enabled) return;
  timer = setInterval(() => { beat().catch(() => {}); }, opts.renewMs);
  timer.unref?.();
  beat().catch(() => {});
}

export function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  for (const w of watching.values()) clearTimeout(w.timer);
  watching.clear();
  held.clear();
  enabled = false;
  up = false;
}

// Whether repos.js asks Atlas before handing a repo on. False while Atlas is down: then the
// lock works on its own, synchronously, as it always did.
export const engaged = () => enabled && up;
// Whether the client runs at all (off in tests and fake mode).
export const active = () => enabled;
export const isUp = () => up;
export const heldLeases = () => [...held.values()].map((h) => ({ ...h }));

function down(why) {
  if (up || !saidDown) log(`atlas: no answer from Atlas at ${opts.url} (${why}); repos are locked by Hestia alone until it answers again`);
  saidDown = true;
  up = false;
  for (const [id, w] of [...watching]) { clearTimeout(w.timer); watching.delete(id); try { w.onDown(); } catch (err) { log(`atlas: ${err.message}`); } }
}

function cameUp() {
  if (!up && saidDown) log('atlas: Atlas answers again; repo leases go through it');
  up = true;
  saidDown = false;
}

// One request to Atlas. { status, body }, or null when Atlas did not answer in time.
async function call(method, p, body) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), opts.timeoutMs);
  t.unref?.();
  try {
    const res = await fetchFn(opts.url + p, {
      method, signal: ctl.signal,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
    return { status: res.status, body: json };
  } catch (err) {
    down(ctl.signal.aborted ? `nothing within ${opts.timeoutMs} ms` : err.message);
    return null;
  } finally { clearTimeout(t); }
}

// Asks for a lease. { granted, id } | { queued, id, position } | { down: true }.
// `holder`: { app: 'hestia', id, label }.
export async function ask({ repo, holder, kind, path = '' }) {
  if (!enabled) return { down: true };
  const r = await call('POST', '/api/leases', { repo, holder: { app: 'hestia', ...holder }, kind, path });
  if (!r) return { down: true };
  cameUp();
  if (r.status !== 200 || !r.body?.id) {
    // Atlas refused the request itself (a repo name it does not take): not a reason to stop work.
    if (!refused.has(repo)) log(`atlas: Atlas refused a lease on ${repo}: ${r.body?.error || r.status}`);
    refused.add(repo);
    return { down: true };
  }
  return r.body.granted ? { granted: true, id: r.body.id } : { queued: true, id: r.body.id, position: r.body.position || 0 };
}

// Waits for a queued lease: polls (which also renews it) until Atlas grants it, then calls
// onGranted(); if Atlas stops answering, onDown() (the repo is then handed on by Hestia alone);
// if Atlas no longer knows the lease (it expired), onGone(): ask again.
export function watch(leaseId, { onGranted, onDown, onGone = onDown, onPosition = () => {} }) {
  unwatch(leaseId);
  const w = { onGranted, onDown, timer: null };
  watching.set(leaseId, w);
  const tick = async () => {
    if (watching.get(leaseId) !== w) return;
    const r = await call('POST', `/api/leases/${leaseId}/renew`, {});
    if (watching.get(leaseId) !== w) return; // withdrawn meanwhile, or down() already told it
    if (!r) return;
    if (r.status === 404) { watching.delete(leaseId); return onGone(); }
    if (r.body?.granted) { watching.delete(leaseId); return onGranted(); }
    onPosition(r.body?.position || 0);
    w.timer = setTimeout(tick, opts.pollMs);
    w.timer.unref?.();
  };
  w.timer = setTimeout(tick, opts.pollMs);
  w.timer.unref?.();
}

export function unwatch(leaseId) {
  const w = watching.get(leaseId);
  if (w) { clearTimeout(w.timer); watching.delete(leaseId); }
}

// Gives a lease back that is not (or no longer) wanted: a withdrawn wait. Fire and forget.
export function withdraw(leaseId) {
  if (!leaseId) return;
  unwatch(leaseId);
  if (enabled && up) call('DELETE', `/api/leases/${leaseId}`).catch(() => {});
}

// repos.js took the repo for `holder` (with the lease `leaseId`, or none while Atlas was down):
// renewed from now on, registered at Atlas later if it has none.
export function hold({ repo, holder, kind, path = '', leaseId = null }) {
  if (!enabled) return;
  held.set(hkey(repo, holder.id), { repo, holder: { app: 'hestia', ...holder }, kind, path, leaseId });
}

// repos.js gave the repo back.
export function drop(repo, holderId) {
  const k = hkey(repo, holderId);
  const h = held.get(k);
  if (!h) return;
  held.delete(k);
  withdraw(h.leaseId);
}

// The heartbeat: renews every held lease, and while Atlas was down, checks whether it is back.
export async function beat() {
  if (!enabled) return;
  if (!up) {
    const r = await call('GET', '/api/leases');
    if (!r) return;
    cameUp();
  }
  for (const h of [...held.values()]) {
    if (!up) return;
    if (h.leaseId) {
      const r = await call('POST', `/api/leases/${h.leaseId}/renew`, { path: h.path });
      if (!r) return;
      if (r.status !== 404 && r.body?.granted) continue;
      if (r.status !== 404) { withdraw(h.leaseId); h.leaseId = null; continue; } // queued behind someone: the work runs anyway
      h.leaseId = null; // expired at Atlas: register it again below
    }
    if (held.get(hkey(h.repo, h.holder.id)) !== h) continue;
    const got = await ask(h);
    if (got.granted) {
      if (held.get(hkey(h.repo, h.holder.id)) === h) h.leaseId = got.id; else withdraw(got.id);
    } else if (got.queued) {
      // Someone else holds it at Atlas: this work started while Atlas was down, so it is
      // not stopped; the wait is withdrawn and tried again at the next beat.
      withdraw(got.id);
    }
  }
}
