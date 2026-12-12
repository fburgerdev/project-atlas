// A paired Atlas can carry an app over its existing private HTTPS listener.
// Give each app a separate loopback origin so absolute links, uploads and
// event streams work without serving app scripts under the Atlas origin.
import http from 'node:http';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { privateRequest } from './client/private-request.mjs';

const methods = new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS']);
const requestFields = ['accept','accept-language','content-type','range','if-none-match','if-modified-since',
  'if-range','if-match','last-event-id','x-hermes-ui','sec-fetch-site','sec-fetch-mode','sec-fetch-dest'];
const responseFields = ['content-type','content-range','accept-ranges','cache-control','content-disposition','etag',
  'last-modified','content-security-policy','x-content-type-options','referrer-policy','vary','location'];
function select(headers, fields) {
  return Object.fromEntries(fields.filter(key => typeof headers[key] === 'string').map(key => [key,headers[key]]));
}
function valid(method, path) {
  return methods.has(method) && typeof path === 'string' && /^\/(?!\/)[^\s\\#]*$/.test(path) && path.length <= 8192;
}
function fail(res, status) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, {'Cache-Control':'no-store'}).end('App route unavailable');
}
export function appRelays({request, enabled}) {
  const listeners = new Map();
  async function listen(peer, app) {
    const server = http.createServer(async (req,res) => {
      try {
        const host = '127.0.0.1:' + server.address().port;
        if (req.headers.host !== host || !privateRequest(req) || !valid(req.method, req.url) ||
            req.headers['sec-fetch-site'] === 'cross-site' ||
            ['authorization','x-atlas-account','x-atlas-delegate','x-atlas-athena','x-hermes-key'].some(key => req.headers[key]) ||
            (req.headers.origin && req.headers.origin !== 'http://' + host)) return fail(res,403);
        if (!enabled(peer,app)) return fail(res,503);
        const controller = new AbortController();
        res.on('close', () => controller.abort());
        const headers = {...select(req.headers,requestFields), 'x-atlas-service':app,
          'x-atlas-method':req.method, 'x-atlas-path':Buffer.from(req.url).toString('base64url'),
          'x-atlas-browser':req.headers.origin ? '1' : '0'};
        const body = ['GET','HEAD'].includes(req.method) ? undefined : req;
        const reply = await request(peer,{method:'POST',headers,body,duplex:'half',signal:controller.signal,redirect:'manual'});
        res.writeHead(reply.status,select(Object.fromEntries(reply.headers),responseFields));
        if (reply.body) await pipeline(Readable.fromWeb(reply.body),res);
        else res.end();
      } catch { fail(res,502); }
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    server.unref();
    return server;
  }
  return {
    async address(peer,app) {
      const key = peer + '/' + app;
      if (!listeners.has(key)) listeners.set(key,listen(peer,app).catch(error => { listeners.delete(key); throw error; }));
      return 'http://127.0.0.1:' + (await listeners.get(key)).address().port + '/';
    },
    async close() {
      for (const listener of listeners.values()) {
        const server = await listener;
        server.close();
        server.closeAllConnections();
      }
      listeners.clear();
    },
  };
}

// The receiving Hub selects the worker and its port after authenticating the
// peer. Never send the peer bearer, cookies or machine-local service keys on.
export async function forwardToWorker(req,res,{port,login,origin}) {
  const method = req.headers['x-atlas-method'];
  const path = Buffer.from(req.headers['x-atlas-path'] || '', 'base64url').toString('utf8');
  if (!Number.isInteger(port) || !valid(method,path)) return fail(res,403);
  const headers = {...select(req.headers,requestFields), forwarded:'for=unknown'};
  if (login) headers['tailscale-user-login'] = login;
  if (origin && req.headers['x-atlas-browser'] === '1') {
    headers.origin = origin;
    headers.host = new URL(origin).host;
  }
  const upstream = http.request({host:'127.0.0.1',port,path,method,headers}, response => {
    res.writeHead(response.statusCode,select(response.headers,responseFields));
    response.on('error', () => res.destroy());
    response.pipe(res);
  });
  upstream.on('error', () => fail(res,502));
  res.on('close', () => upstream.destroy());
  req.once('error', () => upstream.destroy());
  req.pipe(upstream);
}
