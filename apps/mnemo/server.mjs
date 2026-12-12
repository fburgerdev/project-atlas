import { supervise } from '../atlas/client/supervise.mjs';
// Mnemo: the brain, read. No model, no git writes, zero dependencies, Node 20+ (docs/mnemo.md).
//
//   GET /api/health
//   GET /api/search?q=…&in=Core,Threads&limit=30   every term must occur ("a phrase" in quotes)
//   GET /api/note?path=Core/Areas/KStW.md          or ?link=KStW (resolved like a [[wikilink]])
//   GET /api/backlinks?path=…                      the notes that link to it, with the line
//   GET /api/context?project=…&except=<thread id>  the project's note, Left off, area, last thread
//   GET /api/list?prefix=Core/Projects             the notes under a folder
//   GET /api/history?path=…                        the commits that changed a note
//   GET /api/version?path=…&sha=…                  the note at a commit
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVault } from './lib/vault.mjs';
import { historyOf, versionOf } from './lib/history.mjs';

import { createInspector } from '../../packages/lib-ui/inspector-server.mjs';
import { catalog, children } from './inspector.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(HERE, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

// The vault from Atlas ({brain}: apps/mnemo in the data home once Atlas has brain: "mnemo"); run
// without Atlas, Hestia's old clone of fburgerdev/brain.
const DEFAULT_VAULT = process.env.MNEMO_VAULT || path.join(os.homedir(), 'AppData', 'Local', 'app-ai', 'brain');

const send = (res, code, body, type = 'application/json') => {
  if (res.inspectorPayload && type === 'application/json') res.inspectorPayload.response = body;
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};

export function createServer({ vaultDir = DEFAULT_VAULT, vault, directory = process.env.MNEMO_DATA || path.join(os.homedir(), '.local', 'share', 'mnemo'), atlasUrl = process.env.ATLAS_URL || 'http://127.0.0.1:' + (process.env.ATLAS_PORT || 4700) } = {}) {
  let v = vault || null;
  let error = null;
  const get = () => {
    if (v) return v;
    try { v = createVault(vaultDir); error = null; } catch (e) { error = e.message; }
    return v;
  };

  const inspector = createInspector({catalog, directory, children: parent => children(get(), parent)});
  const routes = new Map(catalog.operations.filter(op => op.to === 'mnemo').map(op => [op.method+' '+op.route,op.id]));

  async function handle(req, res) {
    if (await inspector.handle(req,res)) return;
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const id = routes.get(req.method+' '+p);
    const payload = {request:Object.fromEntries(url.searchParams)};
    if (id) inspector.incoming(id,res,payload);
    res.inspectorPayload = payload;
    const q = (k) => url.searchParams.get(k) || '';
    if (p.startsWith('/api/echo/')) {
      const methods = { tree: ['GET'], file: ['GET'], status: ['GET'], update: ['POST'], settings: ['GET', 'PUT'] };
      const op = p.slice('/api/echo/'.length);
      if (!Object.hasOwn(methods, op)) return send(res, 404, { error: 'unknown Echo operation' });
      if (!methods[op].includes(req.method)) return send(res, 405, { error: 'unsupported Echo method' });
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(res, 403, { error: 'cross-origin request' });
      let body;
      if (req.method === 'PUT') {
        body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 1024) return send(res, 413, { error: 'settings too large' });
        }
      }
      try {
        if (body) { try { payload.request = JSON.parse(body); } catch { /* Atlas validates settings. */ } }
        const forwarded = {request:payload.request};
        const upstream = await inspector.outgoing('forward-'+id,async () => {
          const result = await fetch(new URL(p + url.search, atlasUrl), {
            method: req.method, headers: body ? { 'Content-Type': 'application/json' } : {}, body, redirect: 'error',
          });
          forwarded.response = await result.json();
          return result;
        },forwarded);
        return send(res, upstream.status, forwarded.response);
      } catch { return send(res, 503, { error: 'Atlas Echo is unavailable' }); }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Mnemo only reads' });

    if (p === '/api/health') {
      const vv = get();
      return send(res, 200, { ok: true, app: 'mnemo', vault: vaultDir, ...(vv ? vv.stats() : { notes: 0, error }) });
    }
    if (p.startsWith('/api/')) {
      const vv = get();
      if (!vv) return send(res, 503, { error: `no vault at ${vaultDir}: ${error}` });
      if (p === '/api/search') {
        const layers = q('in').split(',').map((s) => s.trim()).filter(Boolean);
        return send(res, 200, { q: q('q'), results: vv.search(q('q'), { layers, limit: Number(q('limit')) || 30 }) });
      }
      if (p === '/api/note') {
        const n = vv.note(q('path') || q('link'));
        return n ? send(res, 200, n) : send(res, 404, { error: 'no such note' });
      }
      if (p === '/api/backlinks') {
        const b = vv.backlinks(q('path') || q('link'));
        return b ? send(res, 200, b) : send(res, 404, { error: 'no such note' });
      }
      if (p === '/api/context') {
        const c = vv.context(q('project'), { except: q('except') });
        return c ? send(res, 200, c) : send(res, 400, { error: 'project is required' });
      }
      if (p === '/api/list') return send(res, 200, { notes: vv.list(q('prefix')) });
      if (p === '/api/history') {
        const rel = vv.resolve(q('path')) || q('path');
        return send(res, 200, { path: rel, commits: await historyOf(vv.root, rel) });
      }
      if (p === '/api/version') {
        const text = await versionOf(vv.root, q('path'), q('sha'));
        return text === null ? send(res, 404, { error: 'not at that commit' }) : send(res, 200, { path: q('path'), sha: q('sha'), text });
      }
      return send(res, 404, { error: 'no such route' });
    }

    // The page.
    const file = p === '/inspector' ? 'inspector.html' : p === '/' ? 'index.html' : p.slice(1);
    if (file.includes('..') || file.includes('\\')) return send(res, 404, 'not found', 'text/plain');
    try {
      const body = await fs.readFile(path.join(PUBLIC, file));
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      return res.end(body);
    } catch { return send(res, 404, 'not found', 'text/plain'); }
  }

  return http.createServer((req, res) => {
    return handle(req, res).catch((e) => send(res, 500, { error: e.message }));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.MNEMO_PORT || process.env.PORT || 4730);
  const host = process.env.HOST || '127.0.0.1';
  supervise(createServer()).listen(port, host, () => console.log(`mnemo on http://${host}:${port}/ reading ${DEFAULT_VAULT}`));
}
