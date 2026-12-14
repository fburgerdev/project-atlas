import { privateRequest } from '../atlas/client/private-request.mjs';
import { supervise } from '../atlas/client/supervise.mjs';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { peopleHierarchy, peopleIndex, readContact } from '../hermes/lib/contacts.mjs';
export { peopleHierarchy };
import { createInspector } from '../../packages/lib-ui/inspector-server.mjs';
import { catalog, dataChildren } from './inspector.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const assets = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/directory.js', ['public/directory.js', 'text/javascript; charset=utf-8']],
  ['/directory.css', ['public/directory.css', 'text/css']],
  ['/inspector', ['public/inspector.html', 'text/html; charset=utf-8']],
  ['/icon.svg', ['public/icon.svg', 'image/svg+xml']],
  ['/manifest.webmanifest', ['public/manifest.webmanifest', 'application/manifest+json']],
  ['/icon-192.png', ['public/icon-192.png', 'image/png']],
  ['/icon-512.png', ['public/icon-512.png', 'image/png']],
  ['/packages/lib-ui/tokens.css', ['../../packages/lib-ui/tokens.css', 'text/css']],
]);

export function createServer({ ownerLogin = process.env.AGORA_OWNER_LOGIN, brain = process.env.AGORA_BRAIN || process.env.MNEMO_VAULT || path.join(os.homedir(), '.local', 'share', 'app-ai', 'brain'),
  directory = process.env.AGORA_DATA || path.join(os.homedir(), '.local','share','agora') } = {}) {
  const inspector = createInspector({ catalog, directory, children: async parent => {
    const nodes = await peopleIndex(brain);
    const person = nodes.find(n => n.id === parent && n.type === 'person');
    if (person) await readContact(brain,person);
    return dataChildren(nodes,parent);
  } });
  const routes = new Map(catalog.operations.map(op => [op.route,op.id]));
  return http.createServer(async (req, res) => {
    const payload = {};
    const json = (code, obj) => {
      payload.response = obj;
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(obj));
    };
    const route = req.url.split('?')[0];
    if (await inspector.handle(req,res)) return;
    if (req.method === 'GET' && routes.has(route)) inspector.incoming(routes.get(route),res,payload);
    if (req.method !== 'GET') return json(405, { error: 'GET required' });
    if (route === '/api/health') return json(200, { ok: true, app: 'agora' });
    try {
      if (route === '/api/hierarchy' || route === '/api/directory') {
        const port = req.socket.localPort;
        if (!['localhost:' + port, '127.0.0.1:' + port, '[::1]:' + port].includes(req.headers.host) ||
            req.headers.origin || !privateRequest(req,route === '/api/directory' ? ownerLogin : undefined))
          return json(403, { error: 'Private access required' });
        if (route === '/api/directory') {
          // A directory view needs no contact fields, aliases or note bodies.
          const nodes = await peopleIndex(brain);
          return json(200,{nodes:nodes.map(({id,type,title,parentId,parentIds})=>({id,type,title,parentId,parentIds}))});
        }
        return json(200, { nodes: await peopleHierarchy(brain) });
      }
      const asset = assets.get(route);
      if (!asset) return json(404, { error: 'Unknown route' });
      const body = await fs.readFile(path.join(here, asset[0]));
      res.writeHead(200, { 'Content-Type': asset[1] }).end(body);
    } catch { json(503, { error: 'Agora source unavailable' }); }
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env=process.env;
  let stop;
  if(env.AGORA_COMPANY) {
    const {listenCompany}=await import('./company.mjs');
    stop=await listenCompany({config:env.AGORA_COMPANY,echo:env.AGORA_ECHO,home:env.AGORA_HOME,
      athena:env.ATHENA_URL,workspace:env.ATLAS_INSTANCE});
  }
  supervise(createServer(),stop).listen(Number(env.PORT) || 4770, '127.0.0.1');
}
