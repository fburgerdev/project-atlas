import { supervise } from '../atlas/client/supervise.mjs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { createInspector } from '../../packages/lib-ui/inspector-server.mjs';
import { catalog, incomingOperation, children } from './inspector.mjs';
import { legacyTalosEnabled, TALOS_RETIRED } from './retirement.mjs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { privateRequest } from '../atlas/client/private-request.mjs';

const assets = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/inspector', ['public/inspector.html', 'text/html; charset=utf-8']],
  ['/dashboard', ['public/index.html', 'text/html; charset=utf-8']],
  ['/inspector-page.js', ['public/inspector-page.js', 'text/javascript']],
  ['/inspector-page.css', ['public/inspector-page.css', 'text/css']],
  ['/app.js', ['public/app.js', 'text/javascript']],
  ['/style.css', ['public/style.css', 'text/css']],
  ['/icon.svg', ['public/icon.svg', 'image/svg+xml']],
  ['/manifest.webmanifest', ['public/manifest.webmanifest', 'application/manifest+json']],
  ['/icon-192.png', ['public/icon-192.png', 'image/png']],
  ['/icon-512.png', ['public/icon-512.png', 'image/png']],
  ['/lib-ui/frame.js', ['../../packages/lib-ui/frame.js', 'text/javascript']],
  ...['tokens', 'components', 'frame'].map(name => ['/lib-ui/' + name + '.css', ['../../packages/lib-ui/' + name + '.css', 'text/css']]),
]);

// The runner's authenticated connection and handover stay on Hestia. The UI
// forwards only Talos operations and never receives GitHub or agent credentials.
export function createServer({ hestia = process.env.TALOS_HESTIA_URL || 'http://127.0.0.1:4317',
  publicHestia = process.env.TALOS_HESTIA_PUBLIC_URL || hestia, ownerLogin = process.env.TALOS_OWNER_LOGIN,
  directory = process.env.TALOS_DATA || process.env.ATLAS_APP_DATA || path.join(os.homedir(),'.local','share','talos') } = {}) {
  const inspector = createInspector({catalog,directory,children:parent => children(parent,async () => {
    const result = await forward('plans','GET','/api/talos/plans',undefined,{});
    if (result.status !== 200) throw Error('Inventory unavailable');
    return JSON.parse(result.text);
  },inspector.exchanges)});
  function forward(id,method,pathname,body,payload) {
    return inspector.outgoing('forward-'+id,async () => {
      const up = await fetch(new URL(pathname,hestia),{method,body,redirect:'error',signal:AbortSignal.timeout(10000),
        headers:body ? {'Content-Type':'application/json'} : {}});
      const text = await up.text();
      try { payload.response = JSON.parse(text); } catch { /* Preserve non-JSON executor responses. */ }
      return {status:up.status,text};
    },payload);
  }
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const error = (code, message) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: message })); };
    try {
      const url = new URL(req.url, 'http://localhost');
      const id = incomingOperation(req.method,url.pathname);
      const payload = {};
      if (id) inspector.incoming(id,res,payload);
      if (!privateRequest(req, ownerLogin)) return error(403, 'Private access required.');
      if (url.pathname.startsWith('/api/inspector/') && Object.keys(req.headers).some(key =>
        key.startsWith('x-forwarded-') || key.startsWith('tailscale-'))) return error(403,'Local clients only');
      if (await inspector.handle(req,res)) return;
      if (req.method === 'GET') {
        if (url.pathname === '/api/health') {
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({ ok: true }));
        }
        if (url.pathname === '/conversation') {
          const target = new URL('/', publicHestia);
          target.searchParams.set('thread', url.searchParams.get('thread') || '');
          res.writeHead(302, { Location: target.href });
          return res.end();
        }
        const asset = assets.get(url.pathname);
        if (asset) {
          const bytes = await readFile(new URL(asset[0], import.meta.url));
          res.writeHead(200, { 'Content-Type': asset[1] });
          // Hestia also serves index.html directly for its embedded plan links.
          if (asset[0] === 'public/index.html') return res.end(bytes.toString('utf8').replace('</head>',
            '<script defer src="/packages/lib-ui/view-switch.js"></script></head>'));
          return res.end(bytes);
        }
      }
      if (!id) return error(404, 'Unknown Talos route.');
      let body;
      if (req.method === 'POST') {
        if ((req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) ||
          ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return error(403, 'Same origin required.');
        if (!legacyTalosEnabled()) return error(410, TALOS_RETIRED);
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return error(415, 'JSON required.');
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          if ((size += chunk.length) > 8192) return error(413, 'Action too large.');
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
        try { payload.request = JSON.parse(body); } catch { /* The executor validates the original bytes. */ }
      }
      const up = await forward(id,req.method,url.pathname,body,payload);
      let response = up.text;
      if (req.method === 'GET' && up.status === 200) {
        const data = JSON.parse(response);
        const retired = !legacyTalosEnabled() || data.retired === true;
        response = JSON.stringify({ ...data, retired, owner: !retired && data.owner });
      }
      res.writeHead(up.status, { 'Content-Type': 'application/json' });
      res.end(response);
    } catch { error(502, 'The Hestia plan inventory is unavailable.'); }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  supervise(createServer()).listen(Number(process.env.TALOS_PORT || process.env.PORT || 4790), '127.0.0.1');
