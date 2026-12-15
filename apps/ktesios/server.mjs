import { supervise } from '../atlas/client/supervise.mjs';
import { startFiling } from './filing.mjs';
import { storageDevice } from '../attachment-access.mjs';
import { privateRequest } from '../atlas/client/private-request.mjs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const assets = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['public/app.js', 'text/javascript']],
  ['/style.css', ['public/style.css', 'text/css']],
  ['/icon.svg', ['public/icon.svg', 'image/svg+xml']],
  ['/manifest.webmanifest', ['public/manifest.webmanifest', 'application/manifest+json']],
  ['/icon-192.png', ['public/icon-192.png', 'image/png']],
  ['/icon-512.png', ['public/icon-512.png', 'image/png']],
  ...['tokens', 'components'].map(name => ['/' + name + '.css', ['../../packages/lib-ui/' + name + '.css', 'text/css']])
]);
const fail = (status, message) => Object.assign(new Error(message), { status });
const json = (res, code, value) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
};
async function body(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw fail(413, 'File exceeds the upload limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function createServer(store, { copies, proxies, scanMs = 30000, ownerLogin = process.env.KTESIOS_OWNER_LOGIN } = {}) {
  let scanning;
  function scan() {
    scanning ??= Promise.resolve().then(() => store.scan()).then(async listing=>{
      try { await copies?.run(); }
      finally { if(listing?.available && proxies)await proxies(); }
    }).finally(() => { scanning = null; });
    return scanning;
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    try {
      if (!privateRequest(req, ownerLogin)) throw fail(403, 'Private access required.');
      const url = new URL(req.url, 'http://localhost');
      const p = url.pathname;
      if (req.method === 'GET') {
        if (p === '/api/destinations' && copies) return json(res,200,await copies.list());
        if (p === '/api/health') return json(res, 200, { ok: true });
        if (p === '/api/files') return json(res, 200, await store.list());
        const match = p.match(/^\/files\/([^/]+)(?:\/versions\/([^/]+))?$/);
        if (match) {
          const id = decodeURIComponent(match[1]);
          const file = (await store.list()).files.find(f => f.id === id);
          if (url.searchParams.has('device') && url.searchParams.get('device') !== storageDevice) throw fail(409, 'Different storage device.');
          if (file?.purged) throw fail(410, 'Attachment permanently deleted.');
          if (!file || (!match[2] && file.deleted)) throw fail(404, 'File unavailable.');
          const pinned = match[2] && file.versions.find(v => String(v.revision) === decodeURIComponent(match[2]));
          if (match[2] && !pinned) throw fail(404, 'Unknown revision.');
          const bytes = await store.read(id, pinned?.revision);
          res.writeHead(200, { 'Content-Type': 'application/octet-stream',
            'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(path.basename(file.path)).replace(/'/g, '%27') });
          return res.end(bytes);
        }
        const asset = assets.get(p);
        if (asset) {
          const bytes = await readFile(new URL(asset[0], import.meta.url));
          res.writeHead(200, { 'Content-Type': asset[1] });
          return res.end(bytes);
        }
      }
      if (req.method === 'POST') {
        const origin = req.headers.origin;
        if ((origin && !['http://' + req.headers.host, 'https://' + req.headers.host].includes(origin)) ||
            ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) throw fail(403, 'Same-origin request required.');
        const type = req.headers['content-type']?.split(';')[0];
        if (p === '/api/uploads') {
          if (type !== 'application/octet-stream') throw fail(415,'Raw bytes required.');
          const file = await store.intake(url.searchParams.get('id'),url.searchParams.get('name'),await body(req,25*1024*1024));
          return json(res,200,{fileId:file.id,revision:file.revision,device:storageDevice});
        }
        if (p === '/api/files') {
          if (type !== 'application/octet-stream') throw fail(415, 'Raw bytes required.');
          const target = url.searchParams.get('path');
          if (!target) throw fail(400, 'A relative path is required.');
          const { id, path: savedPath, revision } = await store.save(target, await body(req, 256 * 1024 * 1024));
          return json(res, 200, { id, path: savedPath, revision });
        }
        if (type !== 'application/json') throw fail(415, 'JSON required.');
        const data = JSON.parse((await body(req, 65536)).toString() || '{}');
        if (p==='/api/destinations' && copies) {
          await copies.configure(data);
          await copies.run();
          return json(res,200,await copies.list());
        }
        if (p === '/api/folder') {
          if (typeof data.folder !== 'string' || !path.isAbsolute(data.folder)) throw fail(400, 'Enter an absolute server folder.');
          if(copies) await copies.primary(data.folder);
          else await store.configure(data.folder);
        } else if (p === '/api/scan') await scan();
        else {
          const match = p.match(/^\/api\/files\/([^/]+)\/(rename|trash|restore)$/);
          if (!match) throw fail(404, 'Unknown action.');
          const id = decodeURIComponent(match[1]);
          if (match[2] === 'rename') await store.rename(id, data.path);
          if (match[2] === 'trash') await (copies || store).trash(id);
          if (match[2] === 'restore') await store.restore(id, data.revision);
        }
        return json(res, 200, await store.list());
      }
      throw fail(404, 'Not found.');
    } catch (error) {
      if (error.syscall === 'link' && ['EXDEV', 'EPERM', 'EOPNOTSUPP', 'ENOTSUP', 'ENOSYS', 'EACCES'].includes(error.code)) {
        return json(res, 422, { error: 'The working folder could not create a hard link. Ktesios needs a filesystem that supports hard links and permission to create them.' });
      }
      json(res, Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : error.code === 'ENOENT' ? 404 : 400, { error: error.message });
    }
  });
  const timer = setInterval(() => scan().catch(e => console.warn('Ktesios scan:', e.message)), scanMs);
  timer.unref();
  if(proxies)scan().catch(e=>console.warn("Ktesios initial scan:",e.message));
  server.finishScan = () => scanning;
  server.once('close', () => clearInterval(timer));
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { openStore } = await import('./store.mjs');
  const data = process.env.KTESIOS_DATA || path.join(os.homedir(), '.local', 'share', 'ktesios');
  const store = await openStore(data);
  const stopFiling = startFiling(data,store);
  const {replication}=await import('./copies.mjs');
  const copies=replication(data,store);
  const {reconcileProxies}=await import('./catalogue.mjs');
  const device=process.env.ATLAS_DEVICE_ID || os.hostname().toLowerCase().replace(/[^a-z0-9-]/g,'-');
  const server = createServer(store,{copies,proxies:()=>reconcileProxies(data,device)});
  supervise(server, async () => { await stopFiling(); await server.finishScan(); await copies.drain(); }).listen(Number(process.env.KTESIOS_PORT || process.env.PORT || 4780), '127.0.0.1');
}
