// Sync for client apps: apps that run on several devices (Odysseus on the laptop now, the phone
// later) and keep a working copy of their data on each one. They do not run git; they talk to
// Atlas over HTTP, and Atlas writes plain files into the data home, which its normal checkpoints
// commit (never one commit per request).
//
// Shared items, one file each:   apps/<app>/items/<kind>/<id>.json
//   { kind, id, updatedAt, device, deleted, data }
//   updatedAt is milliseconds since 1970. On PUT the newer one wins (a tie goes to the larger
//   device name, so every side picks the same winner); a losing PUT is answered with the winner,
//   which the client takes. A delete is a tombstone (deleted: true, data: null), so it wins against
//   an older edit and loses against a newer one. Older versions stay in git history.
// Device-local files, never merged:  devices/<device>/<app>/<file>
//   (Odysseus: open tabs, split, archive, window, history). Written as sent.
//
//   GET    /api/sync/<app>/manifest                    { items: [{ kind, id, updatedAt, device, deleted }] }
//   GET    /api/sync/<app>/items/<kind>/<id>           the item, or 404
//   PUT    /api/sync/<app>/items/<kind>/<id>           { updatedAt, device, data, deleted? } -> { accepted, item }
//   DELETE /api/sync/<app>/items/<kind>/<id>           { updatedAt, device } (body or query) -> { accepted, item }
//   GET    /api/sync/<app>/devices/<device>            { files: [...] }
//   GET    /api/sync/<app>/devices/<device>/<file>     the file as stored
//   PUT    /api/sync/<app>/devices/<device>/<file>     the body is stored as it is
//
// Every name is checked against a strict pattern before it touches a path, so nothing can reach
// outside the app's folders.

import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';

export const APP = /^[a-z0-9][a-z0-9-]{0,40}$/;
export const KIND = /^[a-z][a-z0-9-]{0,30}$/;
export const DEVICE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/; // item ids and device file names
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i; // names Windows will not make files of
export const validName = (s) => typeof s === 'string' && NAME.test(s) && !s.includes('..') && !RESERVED.test(s) && !/\.tmp$/i.test(s);
export const validId = validName;
export const validFile = validName;

const LIMIT = 16 << 20;

// The files an app kept in its folder before it synced through Atlas, taken away once its items
// exist (Odysseus's copy of app-browser-data, imported 06-12-2026; git keeps them).
export const LEGACY = { odysseus: ['state.json', 'history.json', 'logins.age'] };

// > 0 when a is newer than b. Ties go to the larger device name; equal means the same version.
export function compare(a, b) {
  const d = (Number(a.updatedAt) || 0) - (Number(b.updatedAt) || 0);
  if (d) return d;
  const da = String(a.device || ''), db = String(b.device || '');
  return da > db ? 1 : da < db ? -1 : 0;
}

export function createClientSync({ dir, folderFor, log = () => {}, onChange = () => {} }) {
  const appDir = (app) => (folderFor ? folderFor(app) : path.join(dir, 'apps', app));
  const itemFile = (app, kind, id) => path.join(appDir(app), 'items', kind, id + '.json');
  const deviceDir = (app, device) => path.join(dir, 'devices', device, app);
  const legacyDone = new Set();

  function writeAtomic(file, body) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file + '.tmp', body);
    renameSync(file + '.tmp', file);
  }

  function readItem(app, kind, id) {
    try { return JSON.parse(readFileSync(itemFile(app, kind, id), 'utf8')); } catch { return null; }
  }

  function manifest(app) {
    const root = path.join(appDir(app), 'items');
    const items = [];
    for (const kind of existsSync(root) ? readdirSync(root) : []) {
      if (!KIND.test(kind)) continue;
      for (const f of readdirSync(path.join(root, kind))) {
        if (!f.endsWith('.json')) continue;
        const it = readItem(app, kind, f.slice(0, -5));
        if (it) items.push({ kind, id: it.id, updatedAt: it.updatedAt, device: it.device, deleted: !!it.deleted });
      }
    }
    return { app, items };
  }

  // Newer wins. Synchronous from read to write, so two requests can never interleave on one item.
  function put(app, kind, id, body) {
    const updatedAt = Number(body?.updatedAt);
    const device = String(body?.device || '');
    if (!Number.isFinite(updatedAt) || updatedAt < 0) throw new Error('updatedAt must be a number');
    if (!DEVICE.test(device)) throw new Error('bad device name');
    const deleted = !!body.deleted;
    if (!deleted && body.data === undefined) throw new Error('an item needs data');
    const incoming = { kind, id, updatedAt, device, deleted, data: deleted ? null : body.data };
    const current = readItem(app, kind, id);
    if (current) {
      const c = compare(incoming, current);
      if (c < 0) return { accepted: false, item: current };
      if (c === 0) return { accepted: true, item: current };
    }
    writeAtomic(itemFile(app, kind, id), JSON.stringify(incoming, null, 1) + '\n');
    dropLegacy(app);
    onChange(app);
    return { accepted: true, item: incoming };
  }

  function dropLegacy(app) {
    if (legacyDone.has(app)) return;
    legacyDone.add(app);
    for (const f of LEGACY[app] || []) {
      const p = path.join(appDir(app), f);
      if (existsSync(p)) { rmSync(p, { force: true }); log(`sync: ${app}/${f} replaced by items`); }
    }
  }

  function putDevice(app, device, file, body) {
    const existing = getDevice(app, device, file);
    if (existing && existing.equals(body)) return;
    writeAtomic(path.join(deviceDir(app, device), file), body);
    onChange(app);
  }

  function getDevice(app, device, file) {
    try { return readFileSync(path.join(deviceDir(app, device), file)); } catch { return null; }
  }

  function listDevice(app, device) {
    try { return readdirSync(deviceDir(app, device)).filter((f) => validFile(f)); } catch { return []; }
  }

  // The HTTP side. Returns true when it answered.
  async function handle(req, res, pathname) {
    const send = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const parts = pathname.split('/').slice(3).map((s) => { try { return decodeURIComponent(s); } catch { return '\0'; } });
    const [app, area, a, b] = parts;
    if (!APP.test(app || '')) return send(400, { error: 'bad app name' });
    try {
      if (area === 'manifest' && parts.length === 2 && req.method === 'GET') return send(200, manifest(app));
      if (area === 'items' && parts.length === 4) {
        if (!KIND.test(a || '')) return send(400, { error: 'bad kind' });
        if (!validId(b)) return send(400, { error: 'bad id' });
        if (req.method === 'GET') { const it = readItem(app, a, b); return it ? send(200, it) : send(404, { error: 'no such item' }); }
        if (req.method === 'PUT') return send(200, put(app, a, b, await json(req)));
        if (req.method === 'DELETE') {
          const q = new URL(req.url, 'http://x').searchParams;
          const body = await json(req).catch(() => ({}));
          return send(200, put(app, a, b, { updatedAt: body.updatedAt ?? q.get('updatedAt'), device: body.device ?? q.get('device'), deleted: true }));
        }
      }
      if (area === 'devices' && (parts.length === 3 || parts.length === 4)) {
        if (!DEVICE.test(a || '')) return send(400, { error: 'bad device name' });
        if (parts.length === 3 && req.method === 'GET') return send(200, { files: listDevice(app, a) });
        if (parts.length === 4) {
          if (!validFile(b)) return send(400, { error: 'bad file name' });
          if (req.method === 'PUT') { putDevice(app, a, b, await raw(req)); return send(200, { ok: true }); }
          if (req.method === 'GET') {
            const body = getDevice(app, a, b);
            if (!body) return send(404, { error: 'no such file' });
            res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
            return res.end(body);
          }
        }
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      return send(400, { error: String(e.message || e) });
    }
  }

  return { manifest, put, readItem, putDevice, getDevice, listDevice, handle };
}

async function raw(req) {
  const chunks = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > LIMIT) throw new Error('too large'); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function json(req) {
  const t = (await raw(req)).toString('utf8');
  try { return t ? JSON.parse(t) : {}; } catch { throw new Error('not JSON'); }
}
