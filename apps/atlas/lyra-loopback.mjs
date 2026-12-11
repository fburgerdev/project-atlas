import http from 'node:http';
import { privateRequest } from './client/private-request.mjs';

function navigation(req) {
  if (!privateRequest(req) || req.method !== 'GET' || req.headers['sec-fetch-mode'] !== 'navigate' ||
      req.headers['sec-fetch-dest'] !== 'document' || !/^\/(?!\/)/.test(req.url)) return false;
  if (Object.keys(req.headers).some(key => /^(?:authorization|proxy-authorization|cookie|x-)/i.test(key))) return false;
  const url = new URL(req.url, 'http://localhost');
  const path = decodeURIComponent(url.pathname);
  return !/[\\%]/.test(path) && !/(?:^|\/)(?:api|oauth|auth|callback|credentials)(?:\/|$)/i.test(path) &&
    ![...url.searchParams.keys()].some(key => /token|secret|password|credential|^(?:code|state|key|api_key)$/i.test(key));
}

export function lyraLoopback({ port, resolve, log = () => {} }) {
  let server;
  let lastError;
  let transition = Promise.resolve();
  function setEnabled(enabled) {
    transition = transition.then(async () => {
      if (!enabled && server) {
        const closed = new Promise(done => server.close(done));
        server.closeAllConnections();
        await closed;
        server = null;
      } else if (enabled && !server) {
        const listener = http.createServer(async (req, res) => {
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('Referrer-Policy', 'no-referrer');
          res.setHeader('X-Atlas-Loopback', 'lyra');
          try {
            if (req.url === '/sw.js' && req.method === 'GET' && req.headers['service-worker'] === 'script' && privateRequest(req)) {
              res.setHeader('Content-Type', 'text/javascript');
              return res.end('self.addEventListener("install", e => e.waitUntil(self.skipWaiting()));self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));');
            }
            if (!navigation(req)) { res.writeHead(403); return res.end('Open Lyra in your browser.'); }
            const target = new URL(await resolve());
            if (target.protocol !== 'https:' || !target.hostname.endsWith('.ts.net') || target.username || target.password ||
                target.search || target.hash) throw new Error('Invalid owner URL');
            res.writeHead(302, { Location: target.origin + target.pathname.replace(/\/$/, '') + req.url });
            res.end();
          } catch { res.writeHead(503); res.end('Lyra’s owner is unavailable. Reconnect and reload.'); }
        });
        await new Promise((done, reject) => {
          listener.once('error', reject);
          listener.listen(port, '127.0.0.1', done);
        });
        server = listener;
        lastError = null;
      }
    }).catch(error => {
      if (error.message !== lastError) log('Lyra localhost listener:', error.message);
      lastError = error.message;
    });
    return transition;
  }
  return { setEnabled, ownsPort: candidate => Boolean(server?.listening && server.address()?.port === candidate) };
}
