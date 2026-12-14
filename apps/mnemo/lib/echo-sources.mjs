import {areaRanks} from '../../athena/lib/gtd-review.mjs';
import { guidedTree,treeKey } from '../../athena/lib/tree-guides.mjs';
import privacy from '../../odysseus/src/main/privacy.js';
import { reader, date } from './echo-sources/io.mjs';
import { createHash } from 'node:crypto';
import { collectHermes } from './echo-sources/hermes.mjs';
import { collectHestia } from './echo-sources/hestia.mjs';

async function chronos(io, out) {
  const store = await io.json('apps/chronos/calendar.json') ?? await io.json('apps/chronos/entries.json');
  if (store) calendarRows(store,out,'chronos','Core/Calendar.md');
}
function calendarRows(store,out,source,path) {
  for (const entry of store.entries) {
    if (!entry.id || !entry.title || entry.id.startsWith('chase-') || entry.readOnly) continue;
    const id = (source==='chronos'?'chronos:':'athena:calendar:') + createHash('sha256').update(String(entry.id)).digest('hex');
    out.ownerRecords.push({ source, kind:'calendar-entry', id, author:'system',
      title:entry.title, ...(entry.recurrence && {recurrence:entry.recurrence,allDay:entry.allDay}), start:entry.start || entry.when, end:entry.end, eventKind:entry.kind,
      description:[entry.project,entry.location,entry.notes,entry.guests?.join(', ')].filter(Boolean).join('\n\n') });
  }
  const time = e => Date.parse(e.start);
  const rows = [...store.entries].sort((a,b) => time(a) - time(b) || a.id.localeCompare(b.id));
  const entries = rows.map(e => ['## ' + e.title, e.start ? e.start + ' – ' + e.end : e.when + (e.allDay ? ' (all day, end exclusive)' : ''),
    e.project, e.kind, e.location, e.notes, e.guests?.join(', ')].filter(Boolean).join('\n\n'));
  out.files.push({ path, content: ['# Calendar', ...entries].join('\n\n') + '\n' });
}

// Workflow titles are prose. Preserve them in the Markdown heading while
// deriving portable storage names without interpreting slashes as folders.
function workflowNames(nodes) {
  const counts = new Map();
  const names = nodes.map(node => {
    const title = node.title.normalize('NFC');
    const base = title.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'-').replace(/^[. ]+|[. ]+$/g,'')
      .replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i,'_$1$2');
    const short = [...base].slice(0,55).join('').replace(/[. ]+$/g,'') || 'Untitled';
    const key = JSON.stringify([node.parentId,short.toLowerCase().replace(/\.md$/,'')]);
    counts.set(key,(counts.get(key) || 0) + 1);
    return {node,short,key};
  });
  for (const {node,short,key} of names) {
    if (node.title !== short || counts.get(key) > 1)
      node.title = short + ' - ' + createHash('sha256').update(node.id).digest('hex').slice(0,12);
  }
}

async function athena(io, out) {
  const events=await io.json('apps/athena/calendar.json');
  if (events) calendarRows(events,out,'athena','Core/Athena/Calendar.md');
  const definitions=new Set(await io.names('apps/athena/workflows'));
  const guides=new Map();
  for (const folder of await io.names('apps/athena/trees',true)) {
    const key=treeKey(folder);
    if (!key) continue;
    const guide=await io.text('apps/athena/trees/'+folder+'/AGENT.md');
    if (!guide?.trim()) continue;
    if (guides.has(key)) throw Error('Ambiguous tree name');
    guides.set(key,guide.trim());
    if (key!=='gtd') definitions.add(key+'.json');
  }
  for (const filename of definitions) {
    if (!/^[a-z0-9][a-z0-9-]*\.json$/.test(filename)) continue;
    const workflow = filename.slice(0, -5);
    const instructions=guides.get(workflow);
    const definition = await io.json('apps/athena/workflows/' + filename) ?? guidedTree(instructions);
    if (instructions) definition.instructions=instructions;
    if (definition.instructions) out.files.push({ path: 'Agent/Athena/' + workflow + '.md', content: definition.instructions + '\n' });
    const tree = await io.json('apps/athena/trees/' + filename);
    if (workflow==='gtd') for (const e of Object.values(tree?.echo?.evidence || {})) {
      if (e.record?.kind!=='clarification-answer' || e.source!=='hestia' ||
          !/^hestia:[\w-]+:answer$/.test(e.id) || !['apply','keep','clarify'].includes(e.outcome)) continue;
      out.ownerRecords.push({source:'athena',author:'system',kind:'review-result',id:e.id,outcome:e.outcome});
    }
    const ranks=workflow==='gtd'?areaRanks(tree?.nodes || []):new Map();
    const containers = new Set(Object.values(definition.types).flatMap(type => type.parents));
    for (const n of tree?.nodes || []) {
      if (!Object.hasOwn(definition.types, n.type)) throw new Error('Unknown Athena node type in ' + filename);
      const id = workflow + ':' + n.id;
      const parentId = n.parent ? workflow + ':' + n.parent : null;
      out.ownerRecords.push({ source:'athena', kind:'workflow-node', author:'system', id:'athena:' + id,
        parentId:parentId && 'athena:' + parentId, title:n.title, type:n.type, state:n.state, archived:n.archived });
      const note=n.details?.path;
      const knowledge=workflow==='gtd' && ['area','project'].includes(n.type) &&
        /^Core\/.+\.md$/i.test(note) && !['done','completed','cancelled'].includes(n.state)
        ? {note,kind:n.type,rank:ranks.get(n.id)} : undefined;
      out.nodes.push({ id, parentId,...(knowledge && {knowledge}),
        title: n.title, terminal: !containers.has(n.type), archived: n.archived === true,
        content: ['# ' + n.title, n.type, n.state, n.condition,
          n.type==='next-action' && n.details?.due && 'Due '+n.details.due,
          n.details?.instruction,n.details?.waitingOn,n.details?.item,n.details?.trigger].filter(Boolean).join('\n\n') + '\n' });
    }
  }
}

function page(row) {
  if (!privacy.visible(row)) return '';
  try {
    const url = new URL(row.url);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    // A visited URL can contain a signed query, an OAuth fragment or HTTP credentials.
    url.username = url.password = url.search = url.hash = '';
    return [date(row.closedAt || row.lastVisit), row.title, url.href].filter(Boolean).join(' · ');
  } catch { return ''; }
}

async function browsing(io, out) {
  for (const device of await io.names('devices', true)) {
    const folder = 'devices/' + device + '/odysseus/';
    const history = await io.json(folder + 'history.json');
    const session = await io.json(folder + 'session.json');
    for (const [label, rows] of [['History', history], ['Archive', session?.archive]]) {
      if (!rows) continue;
      out.files.push({ path: 'Browsing/' + device + '/' + label + '.md',
        content: ['# ' + label, ...rows.map(page).filter(Boolean)].join('\n\n') + '\n' });
    }
  }
  for (const file of await io.names('apps/odysseus/items/space')) {
    if (!file.endsWith('.json')) continue;
    const item = await io.json('apps/odysseus/items/space/' + file);
    if (item.deleted || item.kind !== 'space') continue;
    out.files.push({ path: 'Browsing/Spaces/' + file.slice(0,-5) + '.md',
      content: ['# ' + item.data.name, ...(item.data.pinned || []).map(page).filter(Boolean)].join('\n\n') + '\n' });
  }
}

// Threads, working documents, shown mail drafts and guidance have canonical Hestia
// exports in the vault. Its mirrored restore data includes unsubmitted input and
// tool transcripts. Only the publisher can decide what else to expose.
// Additional apps may publish inline Markdown at apps/<app>/echo-publication.json
// {"version":1,"files":[{"path":"Agent/Deadalus.md","content":"..."}]}.
// A publication is data, never a list of source paths to open.
const roots = {
  deadalus: ['Agent/', 'Artifacts/'], hestia: ['Threads/', 'Work/', 'Artifacts/Mails/'],
  athena: ['Core/', 'Agent/'], hermes: ['Contacts/'], odysseus: ['Browsing/'], chronos: ['Core/Calendar.md'],
};
async function published(io, out, include = () => true) {
  for (const [app, allowed] of Object.entries(roots)) {
    if (!include(app)) continue;
    const publication = await io.json('apps/' + app + '/echo-publication.json');
    if (!publication) continue;
    if (publication.version !== 1 || !Array.isArray(publication.files)) throw new Error('Unsupported Echo publication from ' + app);
    for (const file of publication.files) {
      if (typeof file?.content !== 'string' || typeof file.path !== 'string' || !file.path.endsWith('.md') ||
          !allowed.some(p => p.endsWith('/') ? file.path.startsWith(p) : file.path === p) ||
          file.path.split('/').some(s => !s || s.startsWith('.') || /[\\:\x00-\x1f]/.test(s))) throw new Error('Invalid Echo publication path from ' + app);
      const old = out.files.findIndex(f => f.path === file.path);
      const record = { path: file.path, content: file.content };
      if (old < 0) out.files.push(record);
      else out.files[old] = record;
    }
  }
}

// Project only the fields used by Echo. Never send a raw tree, dashboard
// history, consumer cursor or arbitrary files to the paired publisher.
export async function ownerProjection(dataRoot, app, options) {
  const io = reader(dataRoot, options);
  const out = { app, files:[], nodes:[], ownerRecords:[] };
  if (app === 'athena') await athena(io,out);
  else if (app === 'chronos') await chronos(io,out);
  else if (app !== 'deadalus') throw Error('Unsupported Echo owner');
  await published(io,out,name => name === app);
  return out;
}

function appendOwner(out, app, snapshot) {
  if (snapshot?.app !== app || !Array.isArray(snapshot.files) || !Array.isArray(snapshot.nodes) ||
      !Array.isArray(snapshot.ownerRecords) || (app !== 'athena' && snapshot.nodes.length) ||
      snapshot.ownerRecords.some(row => row?.source !== app || row.author !== 'system') ||
      snapshot.files.some(file => typeof file.content !== 'string' || typeof file.path !== 'string' ||
        !roots[app].some(p => p.endsWith('/') ? file.path.startsWith(p) : file.path === p)))
    throw Error('Invalid Echo projection from ' + app);
  out.files.push(...snapshot.files);
  out.nodes.push(...snapshot.nodes);
  out.ownerRecords.push(...snapshot.ownerRecords);
}

// dataRoot is the checkout containing apps/ and devices/. Read fresh on every call.
export async function collectEchoSources({ dataRoot, liveChats, owners = {} }) {
  const out = { files: [], nodes: [], people: [], messages: [], chatRecords: [], ownerRecords: [] };
  if (!dataRoot) return out;
  const io = reader(dataRoot);
  await collectHermes(io, out, liveChats);
  await collectHestia(io, out);
  for (const app of ['chronos','athena','deadalus']) {
    if (Object.hasOwn(owners,app)) appendOwner(out,app,owners[app]);
    else if (app === 'chronos') await chronos(io,out);
    else if (app === 'athena') await athena(io,out);
  }
  workflowNames(out.nodes);
  await browsing(io, out);
  await published(io, out, app => !Object.hasOwn(owners,app));
  return out;
}
