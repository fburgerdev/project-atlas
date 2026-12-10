import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { CommandError } from './tree.mjs';

const asset = (file, type) => [type, readFileSync(new URL(file, import.meta.url))];
const assets = new Map([
  ['/', asset('../public/index.html', 'text/html; charset=utf-8')],
  ['/icon.svg', asset('../public/icon.svg', 'image/svg+xml')],
  ['/packages/lib-ui/tokens.css', asset('../../../packages/lib-ui/tokens.css', 'text/css')],
]);

export function waitingServer(service, trees) {
  return createServer(async (req, res) => {
    const json = (code, value) => res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value));
    const pathname = req.url.split('?')[0];
    try {
      if (req.method === 'GET') {
        if (pathname === '/api/health') return json(200, { ok: true, app: 'athena', workflow: 'waiting' });
        if (assets.has(pathname)) {
          const [type, body] = assets.get(pathname);
          return res.writeHead(200, { 'Content-Type': type }).end(body);
        }
      }
      const port = req.socket.localPort;
      if (!['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host) ||
        req.headers.origin || req.headers.forwarded || req.headers['x-forwarded-for']) return json(403, { error: 'Local clients only' });
      if (req.method === 'GET' && pathname === '/api/waiting/work') return json(200, await service.work());
      if (trees && req.method === 'GET' && pathname === '/api/trees') return json(200, { workflows: trees.workflows() });
      const tree = trees && pathname.match(/^\/api\/trees\/([a-z0-9-]+)$/);
      if (tree && req.method === 'GET') return json(200, trees.read(tree[1]));
      if (req.method === 'POST' && (tree || pathname === '/api/waiting/applied')) {
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return json(415, { error: 'JSON required' });
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 4096) return json(413, { error: 'Body too large' });
        }
        let receipt;
        try { receipt = JSON.parse(body); } catch { return json(400, { error: 'Invalid JSON' }); }
        if (tree) return json(200, trees.apply(tree[1], receipt));
        const ok = await service.applied(receipt?.id, receipt?.result);
        return json(ok ? 200 : 409, { ok });
      }
      return json(404, { error: 'Unknown route' });
    } catch (e) {
      if (e instanceof CommandError) return json(e.status, { error: e.message });
      console.error('Athena request:', e.message);
      return json(503, { error: 'Athena temporarily unavailable' });
    }
  });
}

