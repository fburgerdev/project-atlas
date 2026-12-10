// Chronos: the calendar that owns Florian's entries. Zero dependencies, Node 20+.
//
//   GET    /api/health
//   GET    /api/entries?from=YYYY-MM-DD&to=YYYY-MM-DD   entries overlapping [from, to)
//   POST   /api/entries                                 add one
//   GET    /api/entries/:id
//   PATCH  /api/entries/:id                             change fields
//   DELETE /api/entries/:id
//   GET    /api/projects                                areas and projects from the brain, plus names used on entries
//   POST   /api/import/google  { from?, to? }           bring Google Calendar's entries in (default: 6 months back, 18 ahead)
//   GET    /calendar.ics                                every entry as an iCalendar feed
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createStore } from './lib/store.mjs';
import { inRange, parseProjectsIndex, toICS, validDate, addDays } from './lib/model.mjs';
import { fetchGoogle } from './lib/google.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(HERE, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json' };

const DEFAULTS = {
  dataDir: process.env.CHRONOS_DATA || path.join(os.homedir(), '.local', 'share', 'chronos'),
  // From Atlas ({brain}/Core/…: apps/mnemo in the data home once Atlas has brain: "mnemo"); run
  // without Atlas, the Projects Index in Hestia's old clone of fburgerdev/brain.
  projectsFile: process.env.CHRONOS_PROJECTS_INDEX || path.join(os.homedir(), '.local', 'share', 'app-ai', 'brain', 'Core', 'Projects', 'Projects Index.md'),
};

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const readBody = (req) => new Promise((resolve, reject) => {
  let s = '';
  req.on('data', (c) => { s += c; if (s.length > 1e6) { reject(new Error('too large')); req.destroy(); } });
  req.on('end', () => resolve(s));
  req.on('error', reject);
});
const json = async (req) => { const s = await readBody(req); return s ? JSON.parse(s) : {}; };

export function createServer(opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const store = opts.store || createStore(o.dataDir);
  const google = opts.fetchGoogle || fetchGoogle;

  async function projects() {
    let list = [];
    try { list = parseProjectsIndex(await fs.readFile(o.projectsFile, 'utf8')); } catch { /* no brain on this device */ }
    const known = new Set(list.map((p) => p.name));
    for (const e of await store.all()) if (e.project && !known.has(e.project)) { known.add(e.project); list.push({ name: e.project, area: '', kind: 'other' }); }
    return list;
  }

  async function handle(req, res) {
    if (process.env.ATLAS_WORKSPACE_KEY) res.setHeader('X-Atlas-Workspace', process.env.ATLAS_WORKSPACE_KEY);
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const m = req.method;

    if (p === '/api/health') return send(res, 200, { ok: true, app: 'chronos' });

    if (p === '/api/entries' && m === 'GET') {
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      const all = await store.all();
      if (!from && !to) return send(res, 200, { entries: all });
      if (!validDate(from) || !validDate(to)) return send(res, 400, { error: 'from and to are dates (YYYY-MM-DD)' });
      return send(res, 200, { entries: inRange(all, from, to) });
    }
    if (p === '/api/entries' && m === 'POST') {
      try { return send(res, 201, { entry: await store.add(await json(req)) }); }
      catch (e) { return send(res, 400, { error: e.message }); }
    }
    const one = p.match(/^\/api\/entries\/([\w-]{1,80})$/);
    if (one) {
      const id = one[1];
      if (m === 'GET') { const e = await store.get(id); return e ? send(res, 200, { entry: e }) : send(res, 404, { error: 'no such entry' }); }
      if (m === 'PATCH' || m === 'PUT') {
        try { const e = await store.update(id, await json(req)); return e ? send(res, 200, { entry: e }) : send(res, 404, { error: 'no such entry' }); }
        catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (m === 'DELETE') return (await store.remove(id)) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'no such entry' });
    }
    if (p === '/api/projects' && m === 'GET') return send(res, 200, { projects: await projects() });

    if (p === '/api/import/google' && m === 'POST') {
      let body = {};
      try { body = await json(req); } catch { return send(res, 400, { error: 'not JSON' }); }
      const today = new Date().toISOString().slice(0, 10);
      const from = new Date((body.from || addDays(today, -183)) + 'T00:00:00Z').toISOString();
      const to = new Date((body.to || addDays(today, 548)) + 'T00:00:00Z').toISOString();
      try {
        const items = await google({ from, to });
        return send(res, 200, { fetched: items.length, ...(await store.upsertGoogle(items)) });
      } catch (e) { return send(res, 502, { error: e.message }); }
    }

    if (p === '/calendar.ics' && m === 'GET') return send(res, 200, toICS(await store.all()), 'text/calendar; charset=utf-8');

    if (m !== 'GET') return send(res, 405, { error: 'method not allowed' });
    const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'no', 'text/plain');
    try {
      let body = await fs.readFile(file);
      const workspace = process.env.ATLAS_WORKSPACE_NAME;
      if (workspace && rel === 'index.html') {
        const label = workspace.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        body = body.toString().replace('<title>Chronos</title>', () => `<title>Chronos (${label})</title>`)
          .replace('<h1>Chronos</h1>', () => `<h1>Chronos <small>${label}</small></h1>`);
      }
      if (workspace && rel === 'manifest.webmanifest') {
        const name = `Chronos (${workspace})`;
        body = JSON.stringify({ ...JSON.parse(body), name, short_name: name });
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      return res.end(body);
    } catch { return send(res, 404, 'not found', 'text/plain'); }
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) send(res, 500, { error: 'internal error' }); });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 4720;
  const host = process.env.HOST || '127.0.0.1';
  createServer().listen(port, host, () => console.log(`Chronos on http://${host}:${port}/`));
}
