// A paired Atlas can carry an app over its existing private HTTPS listener.
// Give each app a separate loopback origin so absolute links, uploads and
// event streams work without serving app scripts under the Atlas origin.
import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { contractFor } from './transfer-contracts.mjs';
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

// Service traffic shares the local app port. A client label selects a small
// contract, never a credential. The sender checks the local boundary, then
// both ends validate the method, exact target and media type. Browser and
// unmarked traffic always retain forwarding metadata.
function serviceOperation(client, app, method, path, headers) {
  if (client==='chronos' && app==='athena' && ['/api/calendar','/api/calendar/classify'].includes(path))
    return method==='GET' && path==='/api/calendar' || method==='POST' && headers['content-type']?.split(';')[0]==='application/json';
  if (client === 'chronos' && method === 'GET') {
    if (app === 'athena') return /^\/api\/trees(?:\/[a-z0-9-]+)?$/.test(path);
    return ['hermes','agora'].includes(app) && path === '/api/hierarchy';
  }
  if (client !== 'hestia') return false;
  const jsonPost = method === 'POST' && headers['content-type']?.split(';')[0] === 'application/json';
  if (app === 'ktesios') return jsonPost && path === '/api/scan';
  if (app === 'deadalus') return jsonPost && path === '/api/refresh';
  if (app !== 'athena') return false;
  if (method === 'GET') return ['/api/trees/gtd','/api/waiting/work','/api/next-actions'].includes(path);
  return jsonPost && ['/api/dashboard/refresh','/api/mail/review','/api/instructions','/api/next-actions/defer','/api/next-actions/wake'].includes(path);
}
function fail(res, status) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, {'Cache-Control':'no-store'}).end('App route unavailable');
}
// Only a reviewed browser endpoint may be upgraded. The peer token travels
// between Atlas services and is stripped before the worker handshake.
export function bridgeSocket(req,socket,head,url,headers) {
  const key = req.headers['sec-websocket-key'];
  if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket' ||
      req.headers['sec-websocket-version'] !== '13' || !/^[a-zA-Z0-9+/]{22}==$/.test(key))
    return socket.destroy();
  const expected = createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  const upstream = (url.protocol === 'https:' ? https : http).request(url,{agent:false, headers:{
    ...headers,Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Key':key,'Sec-WebSocket-Version':'13',
  }});
  const timer = setTimeout(() => upstream.destroy(Error('Upgrade timed out')),10000);
  const close = () => { clearTimeout(timer); socket.destroy(); };
  socket.on('error',close);
  socket.once('close',() => upstream.destroy());
  upstream.on('error',close);
  upstream.on('response',reply => { reply.destroy(); close(); });
  upstream.on('upgrade',(reply,other,extra) => {
    clearTimeout(timer);
    if (reply.statusCode !== 101 || reply.headers['sec-websocket-accept'] !== expected || socket.destroyed) {
      other.destroy();
      return close();
    }
    other.on('error',close);
    other.once('close',close);
    socket.once('close',() => other.destroy());
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: '+expected+'\r\n\r\n');
    if (extra.length) socket.write(extra);
    if (head.length) other.write(head);
    socket.pipe(other).pipe(socket);
  });
  upstream.end();
}

// Recovery for a browser visiting the local home page. Never echo a URL,
// provider callback, peer error or user data into an app's origin.
async function unavailable(req,res,status,app,atlasPort,appId) {
  if (res.headersSent || req.method !== 'GET' || req.url !== '/' ||
      !req.headers.accept?.includes('text/html') || !/^[a-z0-9-]+$/.test(app)) return fail(res,status);
  const port = atlasPort?.();
  let id;
  try { id = await appId?.(app); } catch { /* the registry may be unavailable too */ }
  const route = id && /^[a-z0-9-]+$/.test(id) ? 'app/'+id : 'apps';
  const link = Number.isInteger(port) && port > 0 && port <= 65535
    ? '<a href="http://127.0.0.1:'+port+'/#'+route+'">Open Atlas</a>' : 'Open Atlas';
  const name = app[0].toUpperCase()+app.slice(1);
  res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
    'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"});
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Can’t reach ${name}</title><style>body{color-scheme:light dark;background:Canvas;color:CanvasText;font:1rem/1.6 system-ui;margin:16vh auto;max-width:32rem;padding:1.5rem}h1{line-height:1.2}a{font-weight:600}</style>
    <main><h1>Can’t reach ${name}</h1><p>${status===503?'Atlas could not find a running owner. A handover may still be in progress.':'The other device may be offline, disconnected from Tailscale or unable to run the app.'}</p>
    <p>${link} to check the device and app status.</p><a href="/">Try again</a></main></html>`);
}

export function appRelays({request, owner, socketRoute, atlasPort, appId, log = () => {}}) {
  const listeners = new Map();
  const pending = new Map();
  const errors = new Map();
  async function listen(app, port) {
    const server = http.createServer(async (req,res) => {
      try {
        res.setHeader('X-Atlas-Loopback', app);
        const host = req.headers.host;
        const navigation = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' &&
          req.headers['sec-fetch-dest'] === 'document' && !req.headers.origin &&
          (req.url === '/' || app === 'hestia' && req.url.startsWith('/auth/google/callback?'));
        if (!['127.0.0.1:'+port, 'localhost:'+port].includes(host) || !privateRequest(req) || !valid(req.method, req.url) ||
            (!navigation && req.headers['sec-fetch-site'] === 'cross-site') ||
            ['authorization','x-atlas-account','x-atlas-delegate','x-atlas-athena','x-hermes-key'].some(key => req.headers[key]) ||
            (req.headers.origin && req.headers.origin !== 'http://' + host)) return fail(res,403);
        const client = req.headers['x-atlas-client'];
        if (client !== undefined && (['origin','referer','cookie','sec-fetch-site','sec-fetch-dest','x-hermes-ui','x-atlas-routed']
          .some(key => req.headers[key] !== undefined) || !serviceOperation(client,app,req.method,req.url,req.headers)))
          return fail(res,403);
        const peer = owner(app);
        if (!peer) return unavailable(req,res,503,app,atlasPort,appId);
        const controller = new AbortController();
        res.on('close', () => controller.abort());
        const headers = {...select(req.headers,requestFields), 'x-atlas-service':app,
          ...(client && {'x-atlas-service-client':client}),
          'x-atlas-method':req.method, 'x-atlas-path':Buffer.from(req.url).toString('base64url'),
          'x-atlas-local-origin':'http://'+host, 'x-atlas-browser':req.headers.origin ? '1' : '0'};
        const body = ['GET','HEAD'].includes(req.method) ? undefined : req;
        const reply = await request(peer,{method:'POST',headers,body,duplex:'half',signal:controller.signal,redirect:'manual'});
        if ([502,503,504].includes(reply.status) && !reply.headers.has('x-atlas-worker-response') &&
            req.method === 'GET' && req.url === '/' && req.headers.accept?.includes('text/html')) {
          await reply.body?.cancel();
          return unavailable(req,res,reply.status,app,atlasPort,appId);
        }
        res.writeHead(reply.status,select(Object.fromEntries(reply.headers),responseFields));
        if (reply.body) await pipeline(Readable.fromWeb(reply.body),res);
        else res.end();
      } catch { unavailable(req,res,502,app,atlasPort,appId); }
    });
    const sockets = new Set();
    server.on('upgrade',async (req,socket,head) => {
      socket.on('error',() => socket.destroy());
      try {
        const host = req.headers.host;
        const peer = owner(app);
        if (!peer || req.url !== contractFor(app)?.browserSocket || !privateRequest(req) ||
            !['127.0.0.1:'+port,'localhost:'+port].includes(host) || req.headers.origin !== 'http://'+host ||
            req.headers.authorization) return socket.destroy();
        sockets.add(socket);
        socket.once('close',() => sockets.delete(socket));
        const {url,headers} = await socketRoute(peer,app);
        if (socket.destroyed || peer !== owner(app)) return socket.destroy();
        bridgeSocket(req,socket,head,url,headers);
      } catch { socket.destroy(); }
    });
    server.closeUpgrades = () => { for (const socket of sockets) socket.destroy(); };
    server.listen(port,'127.0.0.1');
    await once(server,'listening');
    server.unref();
    return server;
  }
  // Wait for socket teardown before giving the same port back to a worker.
  // Only release listeners this Atlas created. A foreign process stays put.
  function set(app, port) {
    const task = (pending.get(app) || Promise.resolve()).then(async () => {
      const current = listeners.get(app);
      if (current && current.address()?.port === port) return;
      if (current) {
        listeners.delete(app);
        const closed = new Promise(done => current.close(done));
        current.closeUpgrades();
        current.closeAllConnections();
        await closed;
      }
      if (port && owner(app)) {
        listeners.set(app,await listen(app,port));
        errors.delete(app);
      }
    }).catch(error => {
      if (errors.get(app) !== error.message) log(app + ' loopback:',error.message);
      errors.set(app,error.message);
    });
    pending.set(app,task);
    return task;
  }
  return {
    set,
    port: app => listeners.get(app)?.address()?.port,
    async close() {
      await Promise.all([...pending.keys()].map(app => set(app,null)));
    },
  };
}

// The receiving Hub selects the worker and its port after authenticating the
// peer. Never send the peer bearer, cookies or machine-local service keys on.
export async function forwardToWorker(req,res,{port,login,origin}) {
  const method = req.headers['x-atlas-method'];
  const path = Buffer.from(req.headers['x-atlas-path'] || '', 'base64url').toString('utf8');
  if (!Number.isInteger(port) || !valid(method,path)) return fail(res,403);
  const client = req.headers['x-atlas-service-client'];
  if (client !== undefined && (req.headers['x-atlas-browser'] !== '0' ||
      !serviceOperation(client,req.headers['x-atlas-service'],method,path,req.headers))) return fail(res,403);
  const headers = client ? select(req.headers,['accept','content-type']) :
    {...select(req.headers,requestFields), forwarded:'for=unknown'};
  if (login && !client) headers['tailscale-user-login'] = login;
  // OAuth must return to the browser's own port, including across instances.
  const local = req.headers['x-atlas-local-origin'];
  if (req.headers['x-atlas-service'] === 'hestia' && /^http:\/\/(localhost|127\.0\.0\.1):[0-9]{1,5}$/.test(local))
    headers['x-atlas-local-origin'] = local;
  if (origin && req.headers['x-atlas-browser'] === '1') {
    headers.origin = origin;
    headers.host = new URL(origin).host;
  }
  const upstream = http.request({host:'127.0.0.1',port,path,method,headers}, response => {
    res.writeHead(response.statusCode,{'x-atlas-worker-response':'1',...select(response.headers,responseFields)});
    response.on('error', () => res.destroy());
    response.pipe(res);
  });
  upstream.on('error', () => fail(res,502));
  res.on('close', () => upstream.destroy());
  req.once('error', () => upstream.destroy());
  req.pipe(upstream);
}
