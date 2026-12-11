import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { privateRequest } from '../atlas/client/private-request.mjs';

const assets = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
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
  publicHestia = process.env.TALOS_HESTIA_PUBLIC_URL || hestia, ownerLogin = process.env.TALOS_OWNER_LOGIN } = {}) {
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const error = (code, message) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: message })); };
    try {
      if (!privateRequest(req, ownerLogin)) return error(403, 'Private access required.');
      const url = new URL(req.url, 'http://localhost');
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
          return res.end(bytes);
        }
      }
      const list = url.pathname === '/api/talos/plans' && req.method === 'GET';
      const action = req.method === 'POST' && (url.pathname === '/api/talos/policy' ||
        /^\/api\/talos\/plans\/[\w-]+\/(confirm|resume|verify|answer|delete|waive|merge)$/.test(url.pathname));
      if (!list && !action) return error(404, 'Unknown Talos route.');
      let body;
      if (action) {
        if ((req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) ||
          ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return error(403, 'Same origin required.');
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return error(415, 'JSON required.');
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          if ((size += chunk.length) > 8192) return error(413, 'Action too large.');
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
      }
      const up = await fetch(new URL(url.pathname, hestia), {
        method: req.method, headers: body ? { 'Content-Type': 'application/json' } : {},
        body, redirect: 'error', signal: AbortSignal.timeout(10000),
      });
      res.writeHead(up.status, { 'Content-Type': 'application/json' });
      res.end(await up.text());
    } catch { error(502, 'The Hestia executor is unavailable. Check its running revision and device handover.'); }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  createServer().listen(Number(process.env.TALOS_PORT || process.env.PORT || 4790), '127.0.0.1');
