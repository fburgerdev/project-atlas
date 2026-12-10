'use strict';
// Syncs the browser's data with Atlas, the data home on the server (the laptop for now), over HTTP.
// Atlas writes it into fburgerdev/data-project-atlas; Odysseus never runs git on its data any more
// and never writes to the old repo app-browser-data (Florian, 07-12-2026).
//
// The data folder stays the working copy: the browser starts from it and works offline. What every
// device shares is cut into items (a space with its pinned tabs, the settings, the logins), each
// with the time it last changed here and the device that changed it; Atlas keeps the newer of two
// versions and answers an older one with the winner, which this side then takes. A delete is sent
// as a tombstone. What belongs to this device (open tabs, history) is sent as files under its name
// and never merged. A change made while Atlas is away is kept in sync.json and sent once it is back.
//
// This module knows nothing of tabs: the browser hands it `items()` (key -> data, the key being
// "<kind>/<id>"), `files()` (name -> data, device-local) and `apply(taken)` (key -> data, or null
// for deleted), and calls `notice()` after every save so a change gets the time it was made.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const DEFAULT_URL = 'http://127.0.0.1:4700';
const APP = 'odysseus';
const KEY = /^[a-z][a-z0-9-]{0,30}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;

const legacySpaceKey = (key) => key.startsWith('space/') && !['space/home', 'space/hestia'].includes(key);

const hash = (data) => crypto.createHash('sha1').update(JSON.stringify(data) ?? 'undefined').digest('hex');

// > 0 when a is newer than b; a tie goes to the larger device name (as Atlas decides it).
function compare(a, b) {
  const d = (Number(a.updatedAt) || 0) - (Number(b.updatedAt) || 0);
  if (d) return d;
  const da = String(a.device || ''), db = String(b.device || '');
  return da > db ? 1 : da < db ? -1 : 0;
}

function deviceName(host = os.hostname()) {
  return String(host).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'device';
}

class AtlasSync {
  // url: a string or a function giving one ('' turns syncing off, for a test profile).
  // fresh: this device has no data of its own yet, so what Atlas has wins over the defaults.
  constructor({ dir, url = DEFAULT_URL, items, files = () => ({}), apply = () => {}, fresh = false, device, log = () => {}, fetch = globalThis.fetch, now = Date.now, timeout = 10000 }) {
    this.dir = dir;
    this.url = typeof url === 'function' ? url : () => url;
    this.items = items;
    this.files = files;
    this.applyTaken = apply;
    this.log = log;
    this.fetch = fetch;
    this.now = now;
    this.timeout = timeout;
    this.file = path.join(dir, 'sync.json');
    this.running = null;
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    this.db = {
      device: (saved && saved.device) || device || deviceName(),
      fresh: saved ? !!saved.fresh : !!fresh,
      known: (saved && saved.known) || {}, // key -> { hash, updatedAt, device, deleted, dirty }
      sent: (saved && saved.sent) || {}, // device file -> hash last sent
      lastSync: (saved && saved.lastSync) || 0,
    };
    if (device) this.db.device = device;
    this.status = { enabled: !!this.url(), lastPush: this.db.lastSync, error: '', pending: 0, device: this.db.device };
    this.noticed = false;
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.db, null, 1));
    fs.renameSync(this.file + '.tmp', this.file);
  }

  pendingCount() {
    return Object.values(this.db.known).filter((k) => k.dirty).length;
  }

  // Compares the items as they are now with what was last synced, stamping each change with the
  // time it is noticed. Returns the items read, for sending.
  notice(current) {
    if (this.applying) return null;
    if (!current) current = this.items();
    const { known } = this.db;
    const me = this.db.device;
    let changed = false;
    const at = this.now();
    for (const [key, data] of Object.entries(current)) {
      if (!KEY.test(key)) continue;
      const h = hash(data);
      const k = known[key];
      if (k && k.hash === h && !k.deleted) continue;
      // On a fresh device the defaults are no one's change: anything Atlas has beats them.
      known[key] = { hash: h, updatedAt: this.db.fresh && !k ? 0 : at, device: me, deleted: false, dirty: true };
      changed = true;
    }
    for (const [key, k] of Object.entries(known)) {
      if (key in current || k.deleted) continue;
      // Read the remote copy before retiring an area: it may have newer pins.
      if (legacySpaceKey(key) && !k.retire) continue;
      known[key] = { hash: null, updatedAt: at, device: me, deleted: true, dirty: true };
      changed = true;
    }
    if (changed) {
      this.status.pending = this.pendingCount();
      try { this.save(); } catch (e) { this.log('saving sync.json: ' + e.message); }
    }
    this.noticed = true;
    return current;
  }

  async call(method, p, body) {
    const base = this.url().replace(/\/+$/, '');
    const res = await this.fetch(`${base}/api/sync/${APP}${p}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': typeof body === 'string' ? 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeout),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!res.ok && res.status !== 404) throw new Error(`Atlas answered ${res.status}${json && json.error ? ': ' + json.error : ''}`);
    return { status: res.status, json };
  }

  // Takes versions from Atlas into the browser, unless this side changed the item since (newer).
  takeAll(winners) {
    if (!winners.length) return 0;
    this.notice();
    const { known } = this.db;
    const taken = {};
    for (const w of winners) {
      const key = `${w.kind}/${w.id}`;
      const k = known[key];
      if (w.local) { taken[key] = null; continue; } // a fresh device's default, dropped without a trace
      if (k && compare(k, w) > 0) continue;
      taken[key] = w.deleted ? null : w.data;
      known[key] = { hash: null, updatedAt: w.updatedAt, device: w.device, deleted: !!w.deleted, dirty: false };
    }
    const keys = Object.keys(taken);
    if (!keys.length) return 0;
    // The browser saves while it takes them in; that save is not a change of its own.
    this.applying = true;
    try { this.applyTaken(taken); } finally { this.applying = false; }
    // What the browser made of them is the version on record, so a repair it made (a missing
    // colour, say) does not come back as a change of this device's.
    const after = this.items();
    for (const key of keys) {
      const k = known[key];
      if (!k) continue;
      if (legacySpaceKey(key) && !k.deleted) k.retire = true;
      else if (key in after) k.hash = hash(taken[key]);
      else if (!k.deleted) delete known[key];
    }
    return keys.length;
  }

  // One round with Atlas. Never throws; the error shows in `status`.
  sync() {
    if (!this.url()) { this.status.enabled = false; return Promise.resolve(this.status); }
    if (this.running) return this.running.then(() => this.sync());
    this.running = this.round().then(() => {
      this.status.error = '';
      this.status.lastPush = this.db.lastSync = this.now();
    }, (err) => {
      const offline = /fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|aborted|timeout/i.test(String(err && (err.cause && err.cause.code || err.message)));
      this.status.error = offline ? 'Atlas is not reachable; changes are kept here and sent when it is back' : String(err.message || err);
      this.log(this.status.error);
    }).then(() => {
      this.status.enabled = true;
      this.status.pending = this.pendingCount();
      try { this.save(); } catch (e) { this.log('saving sync.json: ' + e.message); }
      this.running = null;
      return this.status;
    });
    return this.running;
  }

  async round() {
    this.notice();
    const { known } = this.db;
    const manifest = (await this.call('GET', '/manifest')).json || { items: [] };
    const remote = new Map((manifest.items || []).map((r) => [`${r.kind}/${r.id}`, r]));

    // A new device with Atlas already full: its own defaults (a Home space of its own) go, in the
    // same step that takes Atlas's items, so the browser is never left without a space.
    const drop = [];
    if (this.db.fresh && remote.size) {
      for (const [key, k] of Object.entries(known)) {
        if (remote.has(key) || k.updatedAt !== 0) continue;
        const [kind, id] = key.split('/');
        delete known[key];
        drop.push({ kind, id, updatedAt: 0, device: '', deleted: true, data: null, local: true });
      }
    }
    this.db.fresh = false;

    // Newer on Atlas: fetch (a tombstone needs no fetch). Same: settled. Older there or missing: send ours.
    const got = [];
    for (const [key, r] of remote) {
      const k = known[key];
      const c = k ? compare(r, k) : 1;
      if (c > 0) {
        if (r.deleted) { got.push({ ...r, data: null }); continue; }
        const { status, json } = await this.call('GET', `/items/${r.kind}/${encodeURIComponent(r.id)}`);
        if (status === 200 && json) got.push(json);
      } else if (c === 0) k.dirty = false;
      else k.dirty = true;
    }
    for (const [key, k] of Object.entries(known)) if (!remote.has(key) && !(k.deleted && !k.dirty)) k.dirty = true;
    this.takeAll([...got, ...drop]);
    const present = this.items();
    for (const [key, k] of Object.entries(known)) {
      if (legacySpaceKey(key) && !(key in present) && (!remote.has(key) || compare(k, remote.get(key)) >= 0)) k.retire = true;
    }

    // Send what changed here, with the data as it is now.
    const current = this.notice();
    const losers = [];
    for (const [key, k] of Object.entries(known)) {
      if (!k.dirty) continue;
      if (!k.deleted && !(key in current)) continue;
      const [kind, id] = key.split('/');
      const sent = { updatedAt: k.updatedAt, device: k.device, deleted: !!k.deleted, ...(k.deleted ? {} : { data: current[key] }) };
      const { json } = await this.call('PUT', `/items/${kind}/${encodeURIComponent(id)}`, sent);
      if (!json || !json.item) continue;
      const now = known[key];
      if (json.accepted) { if (now && now.updatedAt === sent.updatedAt && now.device === sent.device) now.dirty = false; }
      else losers.push(json.item);
    }
    this.takeAll(losers);

    // This device's own files, when they changed since they were last sent.
    const files = this.files();
    for (const [name, data] of Object.entries(files)) {
      const body = typeof data === 'string' ? data : JSON.stringify(data, null, 1);
      const h = hash(body);
      if (this.db.sent[name] === h) continue;
      await this.call('PUT', `/devices/${encodeURIComponent(this.db.device)}/${encodeURIComponent(name)}`, body);
      this.db.sent[name] = h;
    }
  }
}

module.exports = { AtlasSync, DEFAULT_URL, compare, deviceName, hash };
