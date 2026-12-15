import { supervise } from '../atlas/client/supervise.mjs';
import http from 'node:http';
import { createInspector } from '../../packages/lib-ui/inspector-server.mjs';
import { catalog, children, incomingOperation } from './inspector.mjs';
import { accessToken } from './lib/atlas-connect.mjs';
import fs from 'node:fs/promises';
import { timingSafeEqual, createHash, randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { calendarPeer } from './lib/owners.mjs';
import { calendarService, fail } from './lib/service.mjs';
import { googleProvider } from './lib/google.mjs';
import { atlasBase, atlasSources, sourceNames } from './lib/sources.mjs';
import { inRange, parseProjectsIndex, toICS, validDate } from './lib/model.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};
const keyFile = () =>
  process.env.CHRONOS_KEY_FILE || path.join(os.homedir(), '.config', 'atlas', 'chronos.key');
async function key() {
  if (process.env.CHRONOS_SERVICE_KEY) return process.env.CHRONOS_SERVICE_KEY;
  try {
    return (await fs.readFile(keyFile(), 'utf8')).trim();
  } catch (e) {
    if (e.code === 'ENOENT') return '';
    throw e;
  }
}
async function provisionKey() {
  if (await key()) return;
  const file = keyFile(),
    tmp = file + '.' + randomUUID();
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(tmp, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  try {
    await fs.link(tmp, file);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  } finally {
    await fs.unlink(tmp);
  }
}
const digest = (s) => createHash('sha256').update(s).digest();
export function createServer(opts = {}) {
  const dir =
    opts.dataDir || process.env.CHRONOS_DATA || path.join(os.homedir(), '.local', 'share', 'chronos');
  const projectsFile = opts.projectsFile || process.env.CHRONOS_PROJECTS_INDEX;
  const core =
    opts.core ||
    path.join(
      process.env.CHRONOS_BRAIN ||
        (projectsFile
          ? path.dirname(path.dirname(path.dirname(projectsFile)))
          : path.join(os.homedir(), '.local', 'share', 'app-ai', 'brain')),
      'Core',
    );
  const secret = () => opts.serviceKey ?? key();
  const atlas = opts.atlas || atlasBase();
  const inspector = createInspector({catalog, directory:dir, children:parent=>children(service,parent)});
  const tracedFetch = (id,url,init) => inspector.outgoing(id,()=>fetch(url,init));
  const service = calendarService({
    dir,
    core,
    provider: opts.provider || googleProvider((url,init) => {
      const id = {POST:'create',PATCH:'update',DELETE:'delete'}[init.method];
      return tracedFetch(id,url,init);
    },()=>accessToken('google',(url,init)=>tracedFetch('renew',url,init))),
    now: opts.now,
    peer:opts.peer || (atlas!=='off' ? calendarPeer(atlas,tracedFetch) : undefined),
    atlas,
    lookups: opts.lookups || atlasSources(atlas,tracedFetch),
  });
  const server = http.createServer(async (req, res) => {
    const payload = {};
    const send = (status, value, type = 'application/json') => {
      payload.response = value;
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(type === 'application/json' ? JSON.stringify(value) : value);
    };
    try {
      const url = new URL(req.url, 'http://localhost'),
        p = url.pathname;
      if (await inspector.handle(req,res)) return;
      const operation = incomingOperation(req.method,p);
      if (operation) inspector.incoming(operation,res,payload);
      if (p === '/api/health') return send(200, { ok: true, app: 'chronos' });
      if (['/api/view/refresh','/api/view/assign'].includes(p) && req.method === 'POST') {
        const host = req.headers.host, port = req.socket.localPort;
        const origin = req.headers.origin;
        const loopback = ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
        const local = loopback && !req.headers.forwarded && !req.headers['x-forwarded-for'] &&
          ['127.0.0.1:', 'localhost:', '[::1]:'].some(prefix => host === prefix + port);
        const configured = process.env.CHRONOS_PUBLIC_ORIGIN;
        const trusted = (local && origin === 'http://' + host) ||
          (loopback && configured && origin === configured && new URL(configured).host === host);
        if (!trusted || req.headers.authorization || req.headers['sec-fetch-site'] === 'cross-site')
          throw fail(403, 'Chronos UI origin required');
        if (p==='/api/view/assign') {
          if (!service.assign || req.headers['content-type']?.split(';')[0]!=='application/json') throw fail(415,'JSON required');
          let raw='';
          req.setEncoding('utf8');
          for await (const chunk of req) {
            raw+=chunk;
            if (raw.length>65536) throw fail(413,'Request too large');
          }
          let body;
          try {body=JSON.parse(raw);} catch {throw fail(400,'Invalid JSON');}
          return send(200,await service.assign(body || {}));
        }
        return send(200, await service.refresh());
      }
      if (['/api/refresh', '/api/mutate', '/api/assign', '/api/conflicts'].includes(p)) {
        const token = await secret();
        if (!token || !timingSafeEqual(digest(req.headers.authorization || ''), digest('Bearer ' + token)))
          return send(403, { error: 'Trusted service required' });
        if (req.method === 'GET' && p === '/api/conflicts')
          return send(200, { conflicts: await service.conflicts() });
        if (req.method === 'POST' && p === '/api/refresh') {
          const result = await service.refresh();
          if (!result.reviewing) return send(200, result);
          await service.reviewed?.();
          return send(200, { ...result, ...await service.status() });
        }
        if (req.method === 'POST' && ['/api/mutate','/api/assign'].includes(p)) {
          const chunks = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 65536) throw fail(413, 'Request too large');
            chunks.push(chunk);
          }
          let reqBody;
          try {
            reqBody = JSON.parse(Buffer.concat(chunks).toString());
          } catch {
            throw fail(400, 'Invalid JSON');
          }
          payload.request = reqBody;
          if(p==='/api/assign') return send(200,await service.assign(reqBody));
          const result = await service.mutate(reqBody);
          return send(result.conflict ? 409 : result.queued ? 202 : 200, result);
        }
        throw fail(405, 'Method not allowed');
      }
      if (req.method !== 'GET') throw fail(405, 'Read-only calendar');
      if (p === '/api/status') return send(200, await service.status());
      if (p === '/api/lookups') {
        const snapshot = await service.lookups();
        return send(200, Object.fromEntries(Object.entries(snapshot).map(([name, info]) =>
          [name, { ...info, nodes: info.nodes.map(({ aliases, emails, ...node }) => node) }])));
      }
      if (p === '/api/projects') {
        const md = await fs
          .readFile(projectsFile || path.join(core, 'Projects', 'Projects Index.md'), 'utf8')
          .catch(() => '');
        return send(200, { projects: parseProjectsIndex(md) });
      }
      if (p === '/api/events') {
        const from = url.searchParams.get('from'),
          to = url.searchParams.get('to');
        if (
          !Number.isFinite(Date.parse(from)) ||
          !Number.isFinite(Date.parse(to)) ||
          Date.parse(from) >= Date.parse(to)
        )
          throw fail(400, 'Expected event time window');
        const query = (url.searchParams.get('query') || '').toLowerCase();
        const rows=url.searchParams.get('availability')==='1'
          ? await service.overlaps(Date.parse(from),Date.parse(to))
          : inRange(await service.entries(),from,to);
        const events = rows
          .filter((e) => e.kind !== 'task' && (e.title + ' ' + (e.notes || '')).toLowerCase().includes(query))
          .slice(0, Math.max(1, Math.min(250, Number(url.searchParams.get('max')) || 100)))
          .map((e) => ({
            id: e.source?.google || e.id,
            chronosId: e.id, kind:e.kind, tentative:e.kind==='landscape',
            title: e.title,
            start: e.start,
            end: e.end,
            allDay: e.allDay,
            location: e.location,
            description: e.notes,
            with: e.guests || [],
            meet: e.meet || undefined,
          }));
        return send(200, { events });
      }
      if (p === '/api/entries' || p.startsWith('/api/entries/') || p === '/calendar.ics') {
        const filters = p === '/api/entries'
          ? Object.fromEntries(sourceNames.map(name => [name, url.searchParams.get(name)])) : {};
        const entries = await service.entries(url.searchParams.get('chase') === '1', filters);
        if (p === '/calendar.ics')
          return send(200, toICS(entries.filter((e) => e.start && e.end)), 'text/calendar; charset=utf-8');
        if (p !== '/api/entries') {
          const entry = entries.find((e) => e.id === p.slice(13));
          return send(entry ? 200 : 404, entry ? { entry } : { error: 'Unknown entry' });
        }
        const from = url.searchParams.get('from'),
          to = url.searchParams.get('to');
        if ((from || to) && (!validDate(from) || !validDate(to)))
          throw fail(400, 'Expected YYYY-MM-DD range');
        return send(200, { entries: from ? inRange(entries, from, to) : entries });
      }
      const rel = p === '/inspector' ? 'inspector.html' : p === '/' || p === '/calendar' ? 'index.html' : decodeURIComponent(p.slice(1));
      if (rel.includes('..') || rel.includes('\\')) throw fail(404, 'File not found');
      const assets = ['frame.css', 'frame.js'].includes(rel) ? '../../packages/lib-ui' : 'public';
      const body = await fs.readFile(path.join(here, assets, rel));
      return send(200, body, types[path.extname(rel)] || 'application/octet-stream');
    } catch (e) {
      send(e.status || (e.code === 'ENOENT' ? 404 : 500), { error: e.message });
    }
  });
  server.flushInspector = async ()=>{
    await service.drain?.();
    await inspector.flush();
  };
  if (opts.retryDelivery) {
    let timer;
    async function tick() {
      try { await service.retryPending(); }
      catch (error) { console.error('Chronos delivery retry:',error.message); }
      if (server.listening) timer=setTimeout(tick,180000).unref();
    }
    server.once('listening',()=>{timer=setTimeout(tick,5000).unref();});
    server.once('close',()=>clearTimeout(timer));
  }
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await provisionKey();
  const server = createServer({retryDelivery:true});
  supervise(server, server.flushInspector).listen(
    Number(process.env.CHRONOS_PORT || process.env.PORT) || 4720,
    process.env.HOST || '127.0.0.1',
  );
}
