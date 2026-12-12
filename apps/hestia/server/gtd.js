import { baseUrl } from './athena.js';

let config = {};
let current = { revision: 0, nodes: [] };
let read;
export const init = settings => { config = settings; };
export const snapshot = () => current;
export const legacyFixture = () => config.fake && !config.athena?.url && !process.env.ATHENA_URL;

async function request(endpoint, command) {
  const url = new URL(endpoint, (await baseUrl(config)).replace(/\/?$/, '/'));
  const options = { signal: AbortSignal.timeout(8000), redirect: 'error', headers: { 'X-Atlas-Client': 'hestia' } };
  if (command) Object.assign(options, { method: 'POST', headers: { ...options.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(command) });
  const result = await fetch(url, options);
  if (!result.ok) throw Object.assign(new Error('Athena GTD returned ' + result.status), { status: result.status });
  return result.json();
}
export async function refresh() {
  if (!read) read = request('api/trees/gtd').then(tree => {
    if (!Array.isArray(tree.nodes) || !Number.isInteger(tree.revision)) throw new Error('Invalid Athena GTD tree');
    current = tree;
    return current;
  }).finally(() => { read = null; });
  return read;
}
export const nextActions = () => request('api/next-actions');
export const act = (operation, payload) => request('api/next-actions/' + operation, payload);
export function groups() {
  const visible = current.nodes.filter(n => !n.archived && !['done','someday'].includes(n.state));
  const areas = new Map(visible.filter(n => n.type === 'area').map(n => [n.id, { id: n.id, name: n.title, isArea: true, projects: [] }]));
  const standalone = { name: 'No area', isArea: false, projects: [] };
  for (const n of visible.filter(n => n.type === 'project')) {
    (areas.get(n.parent) || standalone).projects.push({ id: n.id, name: n.title, about: n.condition || '', status: n.state, paused: n.state === 'paused' });
  }
  return [...areas.values(), ...(standalone.projects.length ? [standalone] : [])];
}

export const ownership = "Athena alone owns the GTD tree, including horizons, areas, projects, actions, waiting and someday. Its Markdown exports and old indexes are read-only. This overrides all vault instructions to file, confirm, create, move, archive, or change tree items, including mail and button decisions. Read legacy project and area notes as background. File new project or area context in Core/Context/<name>.md, preserving durable decisions and working documents. File people and organisations as usual. Chronos owns calendar filing.";
export const protectedTreePaths = ['Next Actions.md', 'Waiting For.md', 'Someday.md', 'Projects', 'Projects Index.md', 'Horizons', 'Areas'];

export function context(project) {
  const nodes = snapshot().nodes;
  const ids = new Set(nodes.filter(n => n.title === project).map(n => n.id));
  const selected = nodes.filter(n => !n.archived && (ids.has(n.id) || ids.has(n.parent) || n.type.startsWith('horizon-')));
  const compact = selected.map(n => {
    if (!n.details?.text || n.type.startsWith('horizon-')) return n;
    const { text, ...details } = n.details;
    return { ...n, details };
  });
  return 'Athena GTD context (revision ' + snapshot().revision + '): ' + JSON.stringify(compact);
}
