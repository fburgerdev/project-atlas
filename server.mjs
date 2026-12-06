// Atlas server: serves the UI on 127.0.0.1 and gathers live state from the machine.
// No dependencies. Live sources: `tailscale status --json` (devices), `gh` (repos, login),
// HTTP probes of each install's URL, and lib-ui's tokens.css fetched from GitHub at start.
// The registry (what Florian records: apps, installs, connections, places) is a JSON file in the data folder.

import http from 'node:http';
import { execFile } from 'node:child_process';
import { promises as fs, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validRegistry, installKey } from './public/model.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.ATLAS_PORT || 4700);
const DATA = process.env.ATLAS_DATA || path.join(process.env.LOCALAPPDATA || path.join(process.env.HOME || ROOT, '.local', 'share'), 'atlas');
const REGISTRY = path.join(DATA, 'registry.json');
const TOKENS_CACHE = path.join(DATA, 'tokens.css');
const LIB_UI = process.env.ATLAS_LIB_UI || 'fburgerdev/lib-ui';

mkdirSync(DATA, { recursive: true });
if (!existsSync(REGISTRY)) copyFileSync(path.join(ROOT, 'seed', 'registry.json'), REGISTRY);

const log = (...a) => console.log(new Date().toISOString(), ...a);

function run(cmd, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout) => {
      resolve({ ok: !err, out: stdout || '' });
    });
  });
}

/* ---------- Registry ---------- */

async function readRegistry() {
  return JSON.parse(await fs.readFile(REGISTRY, 'utf8'));
}

async function writeRegistry(reg) {
  const tmp = REGISTRY + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(reg, null, 2));
  try { await fs.copyFile(REGISTRY, path.join(DATA, 'registry.prev.json')); } catch {}
  await fs.rename(tmp, REGISTRY);
}

/* ---------- Live sources, cached ---------- */

function cached(ttlMs, fn) {
  let at = 0, value, pending;
  const get = async (force) => {
    if (!force && value !== undefined && Date.now() - at < ttlMs) return value;
    if (!pending) pending = fn().then((v) => { value = v; at = Date.now(); return v; }).finally(() => { pending = null; });
    return pending;
  };
  get.clear = () => { at = 0; };
  return get;
}

const tailscale = cached(20_000, async () => {
  const r = await run('tailscale', ['status', '--json']);
  if (!r.ok) return { running: false, devices: [] };
  try {
    const j = JSON.parse(r.out);
    const host = (p) => (p.DNSName || p.HostName || '').split('.')[0].toLowerCase();
    const dev = (p, self) => ({
      id: host(p), hostname: p.HostName, dns: (p.DNSName || '').replace(/\.$/, ''), os: p.OS,
      ip: (p.TailscaleIPs || [])[0] || '', online: self ? true : !!p.Online, self,
      lastSeen: p.LastSeen && !p.LastSeen.startsWith('0001') ? p.LastSeen : null,
    });
    return {
      running: j.BackendState === 'Running',
      devices: [dev(j.Self, true), ...Object.values(j.Peer || {}).map((p) => dev(p, false))],
    };
  } catch { return { running: false, devices: [] }; }
});

const github = cached(10 * 60_000, async () => {
  const auth = await run('gh', ['auth', 'status']);
  const owners = ['fburgerdev', 'TheOater'];
  const lists = await Promise.all(owners.map((o) =>
    run('gh', ['repo', 'list', o, '--limit', '200', '--json', 'nameWithOwner,isPrivate,pushedAt,description,url'], 30000)));
  const repos = lists.flatMap((r) => { try { return r.ok ? JSON.parse(r.out) : []; } catch { return []; } })
    .map((x) => ({ name: x.nameWithOwner, private: x.isPrivate, pushedAt: x.pushedAt, description: x.description || '', url: x.url }))
    .sort((a, b) => (b.pushedAt || '').localeCompare(a.pushedAt || ''));
  return { loggedIn: auth.ok, repos };
});

// Two tries before "down": the first request after a start can be slow (DNS, TLS over Tailscale).
async function probe(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: 'manual' });
      if (res.status < 500) return 'up';
    } catch {}
  }
  return 'down';
}

const probes = cached(20_000, async () => {
  const reg = await readRegistry();
  const jobs = reg.apps.flatMap((a) => (a.installs || []).filter((i) => i.url).map(async (i) => [installKey(a.id, i.device), await probe(i.url)]));
  return Object.fromEntries(await Promise.all(jobs));
});

async function liveState(force = false) {
  const [ts, gh, pr] = await Promise.all([tailscale(force), github(force), probes(force)]);
  return {
    devices: ts.devices,
    repos: gh.repos,
    checks: { tailscale: ts.running, github: gh.loggedIn },
    probes: pr,
    at: new Date().toISOString(),
  };
}

/* ---------- App icons: each app's own icon, read from the page it serves ---------- */

const iconCache = new Map(); // appId -> { at, type, body } (body null = none found)

async function appIcon(appId) {
  const hit = iconCache.get(appId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit;
  const reg = await readRegistry();
  const app = reg.apps.find((a) => a.id === appId);
  let found = null;
  for (const inst of (app?.installs || []).filter((i) => i.url)) {
    try {
      const page = await fetch(inst.url, { signal: AbortSignal.timeout(5000) });
      const html = await page.text();
      const tag = (html.match(/<link[^>]+rel=["'](?:shortcut )?icon["'][^>]*>/i) || [])[0];
      const href = tag && (tag.match(/href=["']([^"']+)["']/i) || [])[1];
      if (!href) continue;
      const res = await fetch(new URL(href, inst.url), { signal: AbortSignal.timeout(5000) });
      if (!res.ok) continue;
      found = { type: res.headers.get('content-type') || 'image/svg+xml', body: Buffer.from(await res.arrayBuffer()) };
      break;
    } catch {}
  }
  const entry = { at: Date.now(), ...(found || { type: '', body: null }) };
  iconCache.set(appId, entry);
  return entry;
}

/* ---------- lib-ui tokens: fetched at start, bundled copy as fallback ---------- */

async function refreshTokens() {
  const r = await run('gh', ['api', `repos/${LIB_UI}/contents/tokens.css`, '-H', 'Accept: application/vnd.github.raw']);
  if (r.ok && r.out.includes(':root')) { await fs.writeFile(TOKENS_CACHE, r.out); log('tokens.css taken from', LIB_UI); }
  else log('tokens.css: could not reach', LIB_UI, '- using the last copy');
}

/* ---------- HTTP ---------- */

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

/* Edge keeps a window's favicon by its URL, so a changed icon.svg would keep showing the old one.
   The page and the manifest get icon.svg?v=<content hash>: a new icon is a new URL. */
async function versionIcon(body) {
  let svg;
  try { svg = await fs.readFile(path.join(PUBLIC, 'icon.svg')); } catch { return body; }
  const v = createHash('sha256').update(svg).digest('hex').slice(0, 8);
  return body.toString('utf8').replace(/(["'])icon\.svg\1/g, `$1icon.svg?v=${v}$1`);
}

async function readBody(req) {
  let s = '';
  for await (const chunk of req) { s += chunk; if (s.length > 2 << 20) throw new Error('too large'); }
  return s;
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (p === '/api/state' && req.method === 'GET') {
    const force = url.searchParams.has('refresh');
    const [registry, live] = await Promise.all([readRegistry(), liveState(force)]);
    return send(res, 200, { registry, live });
  }
  if (p === '/api/registry' && req.method === 'PUT') {
    let reg;
    try { reg = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'not JSON' }); }
    if (!validRegistry(reg)) return send(res, 400, { error: 'registry has the wrong shape' });
    await writeRegistry(reg);
    probes.clear();
    return send(res, 200, { ok: true });
  }
  if (req.method !== 'GET') return send(res, 405, { error: 'method' });

  if (p.startsWith('/api/icon/') && req.method === 'GET') {
    const icon = await appIcon(decodeURIComponent(p.slice('/api/icon/'.length)));
    if (!icon.body) return send(res, 404, 'none', 'text/plain');
    res.writeHead(200, { 'Content-Type': icon.type, 'Cache-Control': 'max-age=600' });
    return res.end(icon.body);
  }
  if (p === '/tokens.css') {
    const file = existsSync(TOKENS_CACHE) ? TOKENS_CACHE : path.join(PUBLIC, 'tokens.css');
    return send(res, 200, await fs.readFile(file), 'text/css');
  }
  const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'no', 'text/plain');
  let body;
  try { body = await fs.readFile(file); }
  catch { return send(res, 404, 'not found', 'text/plain'); }
  if (rel === 'index.html' || rel === 'manifest.webmanifest') body = await versionIcon(body);
  return send(res, 200, body, TYPES[path.extname(file)] || 'application/octet-stream');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => { log('error', e); if (!res.headersSent) send(res, 500, { error: String(e.message || e) }); });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { log(`port ${PORT} in use: Atlas is already running`); process.exit(0); }
  throw e;
});

server.listen(PORT, '127.0.0.1', () => {
  log(`Atlas on http://127.0.0.1:${PORT}/ · data in ${DATA}`);
  refreshTokens();
  liveState().catch(() => {});
});
