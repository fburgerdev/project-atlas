import { baseUrl, refreshQuestions } from './athena.js';

let config = {};
let current = { revision: 0, nodes: [] };
let read;
export const init = settings => { config = settings; };
export const snapshot = () => current;
export const legacyFixture = () => config.fake && !config.athena?.url && !process.env.ATHENA_URL;

async function request(endpoint, command, timeout = 8000) {
  const url = new URL(endpoint, (await baseUrl(config)).replace(/\/?$/, '/'));
  const options = { signal: AbortSignal.timeout(timeout), redirect: 'error', headers: { 'X-Atlas-Client': 'hestia' } };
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
export async function reviewMail() {
  const {professionalDigest}=await import('./hermes.js');
  const {checks}=await request('api/mail/review', {}, 150000);
  // A refresh begun before the owner committed may still be in flight.
  if (read) await read.catch(()=>{});
  return {checks,...await professionalDigest((await refresh()).nodes)};
}
export const questions = async () => (await request('api/waiting/work')).requests.slice(0,100);
export async function update() {
  const { errors } = await request('api/dashboard/refresh', {}, 150000);
  if (!Array.isArray(errors)) throw Error('Athena did not confirm the review.');
  if (read) await read.catch(() => {});
  const [{ revision }] = await Promise.all([refresh(), refreshQuestions(config)]);
  return { revision, warnings: errors };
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

export const ownership = "Athena alone owns the GTD tree, including horizons, causes, areas, projects, actions, waiting and someday. Its Markdown exports and old indexes are read-only. This overrides all vault instructions to file, confirm, create, move, archive, or change tree items, including mail and button decisions. Read legacy project and area notes as background. File new project or area context in Core/Context/<name>.md, preserving durable decisions and working documents. File people and organisations as usual. Chronos owns calendar filing.";
export const protectedTreePaths = ['Next Actions.md', 'Waiting For.md', 'Someday.md', 'Projects', 'Projects Index.md', 'Horizons', 'Areas'];

export function context(project) {
  const nodes = snapshot().nodes;
  const ids = new Set(nodes.filter(n => n.title === project).map(n => n.id));
  const selected = nodes.filter(n => !n.archived && (ids.has(n.id) || ids.has(n.parent) || n.type === 'cause' || n.type.startsWith('horizon-')));
  const compact = selected.map(n => {
    if (!n.details?.text || n.type.startsWith('horizon-')) return n;
    const { text, ...details } = n.details;
    return { ...n, details };
  });
  return 'Athena GTD context (revision ' + snapshot().revision + '): ' + JSON.stringify(compact);
}

// Use the very same source identity as Echo. A timeout is ambiguous: the tree
// may already have changed. Leave recovery to the owner's evidence review.
export function createProject(threadId, message) {
  return instruct({
    source: 'hestia', kind: 'turn', author: 'user', threadId,
    id: 'hestia:' + threadId + ':' + message.id, text: message.text, ts: message.ts,
  });
}

export function setFirstAction(thread, text) {
  return instruct({
    source: 'hestia', kind: 'clarification-answer', author: 'user', threadId: thread.id,
    id: 'hestia:' + thread.id + ':answer', ts: thread.doneAt, text,
    clarificationId: thread.card.id, clarificationSource: 'athena', choice: thread.card.answer.choice,
  });
}

async function instruct(record) {
  const receipt = await request('api/instructions', record);
  if (!receipt?.id || !receipt.title || !receipt.state || !Number.isInteger(receipt.revision))
    throw new Error('Unconfirmed Athena project');
  // A failed follow-up read must not turn a committed write into an apparent failure.
  void refresh().catch(() => {});
  void refreshQuestions(config).catch(() => {});
  return receipt;
}
