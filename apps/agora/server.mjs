import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createInspector } from '../../packages/lib-ui/inspector-server.mjs';
import { catalog, dataChildren } from './inspector.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const key = (type, name) => type + '-' + createHash('sha256').update(name.normalize('NFC')).digest('hex').slice(0, 32);
const assets = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/inspector', ['public/inspector.html', 'text/html; charset=utf-8']],
  ['/icon.svg', ['public/icon.svg', 'image/svg+xml']],
  ['/manifest.webmanifest', ['public/manifest.webmanifest', 'application/manifest+json']],
  ['/icon-192.png', ['public/icon-192.png', 'image/png']],
  ['/icon-512.png', ['public/icon-512.png', 'image/png']],
  ['/packages/lib-ui/tokens.css', ['../../packages/lib-ui/tokens.css', 'text/css']],
]);

// The index groups actual person notes. Links in explanatory prose and roster pointers aren't people.
async function peopleIndex(brain) {
  const dir = path.join(brain, 'Core', 'People');
  const [files, index] = await Promise.all([fs.readdir(dir), fs.readFile(path.join(dir, 'People Index.md'), 'utf8')]);
  const names = new Set(files.filter(f => f.endsWith('.md')).map(f => f.slice(0, -3)));
  const nodes = new Map();
  let group;
  for (const line of index.split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const title = heading[1];
      group = { id: key('group', title), type: 'group', title, parentId: null };
      continue;
    }
    const link = /^\s*[-*]\s+\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/.exec(line);
    if (!link) continue;
    const name = link[1].replace(/^Core\/People\//, '').trim();
    if (!names.has(name) || ['People Index', 'PBU Community Members'].includes(name)) continue;
    const id = key('person', name), short = name.replace(/\s+\([^()]*\)$/, '');
    const person = nodes.get(id) || { id, type: 'person', title: short, parentId: group?.id || null, parentIds: [], aliases: [name], emails: [] };
    if (link[2] && !person.aliases.includes(link[2])) person.aliases.push(link[2]);
    if (group && !person.parentIds.includes(group.id)) {
      nodes.set(group.id, group);
      person.parentId ??= group.id;
      person.parentIds.push(group.id);
    }
    nodes.set(id, person);
  }
  return [...nodes.values()];
}

async function readContact(brain, person) {
  const dir = path.join(brain, 'Core', 'People');
  const note = await fs.readFile(path.join(dir, person.aliases[0] + '.md'), 'utf8');
  // Only the person's own labelled contact field, never an address quoted in their history.
  for (const line of note.split(/\r?\n/)) {
    const field = /^\s*(?:[-*]\s+)?(?:\*\*)?(?:e-?)?mail(?:\*\*)?:\s*(?:\*\*)?(.*)$/i.exec(line);
    if (field) person.emails.push(...(field[1].match(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/ig) || []));
  }
}

export async function peopleHierarchy(brain) {
  const nodes = await peopleIndex(brain);
  await Promise.all(nodes.filter(n => n.type === 'person').map(person => readContact(brain,person)));
  return nodes;
}

export function createServer({ brain = process.env.AGORA_BRAIN || process.env.MNEMO_VAULT || path.join(os.homedir(), '.local', 'share', 'app-ai', 'brain'),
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
      if (route === '/api/hierarchy') {
        const port = req.socket.localPort;
        if (!['localhost:' + port, '127.0.0.1:' + port, '[::1]:' + port].includes(req.headers.host) ||
            req.headers.origin || req.headers.forwarded || req.headers['x-forwarded-for']) return json(403, { error: 'Local clients only' });
        return json(200, { nodes: await peopleHierarchy(brain) });
      }
      const asset = assets.get(route);
      if (!asset) return json(404, { error: 'Unknown route' });
      const body = await fs.readFile(path.join(here, asset[0]));
      res.writeHead(200, { 'Content-Type': asset[1] }).end(body);
    } catch { json(503, { error: 'Agora source unavailable' }); }
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  createServer().listen(Number(process.env.PORT) || 4770, '127.0.0.1');
