import { privateRequest } from '../../atlas/client/private-request.mjs';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { delegate } from './delegations.mjs';
import { CommandError } from './tree.mjs';
import { incomingId } from './inspector.mjs';

const asset = (file, type) => [type, readFileSync(new URL(file, import.meta.url))];
const assets = new Map([
  ['/', asset('../public/index.html', 'text/html; charset=utf-8')],
  ['/inspector', asset('../public/inspector.html', 'text/html; charset=utf-8')],
  ['/dashboard', asset('../public/index.html', 'text/html; charset=utf-8')],
  ['/icon.svg', asset('../public/icon.svg', 'image/svg+xml')],
  ['/manifest.webmanifest', asset('../public/manifest.webmanifest', 'application/manifest+json')],
  ['/icon-192.png', asset('../public/icon-192.png', 'image/png')],
  ['/icon-512.png', asset('../public/icon-512.png', 'image/png')],
  ['/packages/lib-ui/tokens.css', asset('../../../packages/lib-ui/tokens.css', 'text/css')],
]);

const dashboardAssets = new Map([
  ['/work.js', 'text/javascript; charset=utf-8'],
  ['/dashboard.js', 'text/javascript; charset=utf-8'],
  ['/dashboard.css', 'text/css; charset=utf-8'],
]);

export function waitingServer(service, trees, dashboard, inspector, ownerLogin = process.env.ATHENA_OWNER_LOGIN) {
  const pending = new Set();
  let draining = false;
  const server = createServer((req, res) => {
    if (draining) return res.writeHead(503, { Connection: 'close' }).end();
    const task = handle(req, res);
    pending.add(task);
    task.finally(() => pending.delete(task));
  });
  server.drain = async () => {
    draining = true;
    await Promise.all([new Promise(resolve => server.close(resolve)), ...pending]);
  };
  return server;

  async function handle(req, res) {
    const payload = {};
    function json(code,value) {
      payload.response = value;
      res.writeHead(code, { 'Content-Type':'application/json', 'Cache-Control':'no-store' }).end(JSON.stringify(value));
    }
    const pathname = req.url.split('?')[0];
    try {
      if (await inspector?.handle(req,res)) return;
      const op = incomingId(req.method,pathname);
      if (op) inspector?.incoming(op,res,payload);
      if (req.method === 'GET') {
        if (pathname === '/api/health') return json(200, { ok: true, app: 'athena', workflow: 'gtd' });
        if (dashboardAssets.has(pathname)) {
          const [type, body] = asset('../public' + pathname, dashboardAssets.get(pathname));
          return res.writeHead(200, { 'Content-Type': type }).end(body);
        }
        if (assets.has(pathname)) {
          const [type, body] = assets.get(pathname);
          return res.writeHead(200, { 'Content-Type': type }).end(body);
        }
      }
      const port = req.socket.localPort;
      const local = ['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host);
      const dashboardRoute = dashboard && (pathname === '/api/dashboard' || pathname === '/api/dashboard/refresh');
      // A verified Tailscale owner may view and refresh the dashboard.
      // Tree commands and service APIs retain their loopback restriction.
      const trusted = dashboardRoute ? privateRequest(req, ownerLogin) : local && privateRequest(req);
      const origin = (local ? 'http://' : 'https://') + req.headers.host;
      if (!trusted || (req.headers.origin !== undefined && (!dashboardRoute || req.headers.origin !== origin)) ||
        (dashboardRoute && req.headers['sec-fetch-site'] === 'cross-site')) return json(403, { error: 'Private client required' });
      if (dashboardRoute && req.method === 'GET' && pathname === '/api/dashboard') return json(200, await dashboard.read());
      if (dashboardRoute && req.method === 'POST' && pathname === '/api/dashboard/refresh') return json(200, await dashboard.refresh());
      if (req.method === 'POST' && pathname === '/api/echo/wake') {
        // The owner polls the published revision on its own clock.
        return json(200, { ok:true });
      }
      if (req.method === 'GET' && pathname === '/api/waiting/work') {
        await service.ready?.();
        return json(200, await service.work());
      }
      if (req.method === 'GET' && pathname === '/api/next-actions') {
        await service.ready();
        return json(200,service.actions());
      }
      if (trees && req.method === 'GET' && pathname === '/api/trees') return json(200, { workflows: trees.workflows() });
      const assignments = trees && pathname.match(/^\/api\/trees\/([a-z0-9][a-z0-9-]*)\/delegations$/);
      if (assignments && assignments[1]==='gtd') return json(404,{error:'Company workflow required'});
      if (assignments && req.method==='GET') return json(200,trees.read(assignments[1]).delegations || []);
      const tree = trees && pathname.match(/^\/api\/trees\/([a-z0-9-]+)$/);
      // Local revisions remain accessible during handover and before the first
      // import. The importer merges against the latest committed tree.
      if (tree && req.method === 'GET') {
        const {definition,nodes,revision} = trees.read(tree[1]);
        return json(200,{definition,nodes,revision});
      }
      const calendar=service.calendar && ['/api/calendar','/api/calendar/classify'].includes(pathname);
      if (calendar && pathname==='/api/calendar' && req.method==='GET') return json(200,service.calendar.read());
      const action = pathname.match(/^\/api\/next-actions\/(wake|defer)$/);
      const review = pathname === '/api/mail/review';
      const instruction = pathname === '/api/instructions';
      if (req.method === 'POST' && (assignments || calendar || tree || action || instruction || review || pathname === '/api/waiting/applied')) {
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return json(415, { error: 'JSON required' });
        req.setEncoding('utf8');
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > (calendar ? 8000000 : 4096)) return json(413, { error: 'Body too large' });
        }
        let receipt;
        try { receipt = JSON.parse(body); } catch { return json(400, { error: 'Invalid JSON' }); }
        if (calendar) return json(200,pathname.endsWith('/classify') ? await service.calendar.classify(receipt) : service.calendar.save(receipt));
        if (assignments) return json(200,delegate(trees,assignments[1],receipt));
        payload.request = receipt;
        if (review) return json(200,await service.reviewMail());
        if (instruction) return json(200, await service.instruct(receipt));
        if (action) {
          await service.ready();
          return json(200,service.act(action[1],receipt));
        }
        if (tree) return json(200, trees.apply(tree[1], receipt));
        const ok = await service.applied?.(receipt?.id, receipt?.result);
        return json(ok ? 200 : 409, { ok });
      }
      return json(404, { error: 'Unknown route' });
    } catch (e) {
      if (e instanceof CommandError) return json(e.status, { error: e.message });
      console.error('Athena request:', e.message);
      return json(503, { error: 'Athena temporarily unavailable' });
    }
  }
}

