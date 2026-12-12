import { createHash } from 'node:crypto';

const horizonIndex = 'Core/Horizons/Horizons Index.md';
const projectIndex = 'Core/Projects/Projects Index.md';
const lists = ['Next Actions', 'Waiting For', 'Someday'];
const link = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/;
const label = text => text.replace(new RegExp(link, 'g'), (_, target, alias) => alias || target.split('/').pop()).trim();
const name = path => path.split('/').pop().replace(/\.md$/i, '');
const folded = text => text.trim().toLowerCase();
const directLink = new RegExp('^' + link.source + '$');
const target = text => (text.trim().match(directLink)?.[1] || text).trim().replace(/\.md$/i, '');

function cells(line) {
  const contents = line.trim().replace(/^\||\|$/g, '');
  const values = [''];
  for (const [part] of contents.matchAll(/\[\[[^\]]+\]\]|\\.|\||[^\\|[]+|./g)) {
    if (part === '|') values.push('');
    else values[values.length - 1] += part.replace(/\\\|/g, '|');
  }
  return values.map(value => value.trim());
}

export async function readGtdGraph(mnemoUrl,fetcher = fetch) {
  async function get(route, params, optional = false) {
    const url = new URL('/api/' + route, mnemoUrl);
    url.search = new URLSearchParams(params);
    const response = await fetcher(url, { signal: AbortSignal.timeout(15000) });
    if (optional && response.status === 404) return null;
    if (!response.ok) throw new Error('Mnemo ' + route + ' returned HTTP ' + response.status);
    return response.json();
  }
  async function note(path, optional = false) {
    const data = await get('note', { path }, optional);
    if (optional && data === null) return null;
    if (typeof data?.text !== 'string') throw new Error('Missing Mnemo note text');
    return data.text;
  }
  async function catalog(prefix) {
    const { notes } = await get('list', { prefix });
    if (!Array.isArray(notes)) throw new Error('Missing Mnemo note list');
    return notes.filter(row => row.path.startsWith(prefix + '/') && row.path.endsWith('.md'));
  }
  const [horizons, index, actions, areas, projects] = await Promise.all([
    note(horizonIndex, true), note(projectIndex, true), Promise.all(lists.map(key => note('Core/' + key + '.md', true))),
    catalog('Core/Areas'), catalog('Core/Projects')
  ]);

  // A new Atlas workspace may never have had Markdown GTD lists. Require a
  // responding Mnemo and distinguish an empty workspace from a damaged import.
  const legacyNotes = [horizons, index, ...actions];
  if (legacyNotes.every(text => text === null) && !areas.length && !projects.length)
    return {nodes:[], source:'Mnemo'};
  if (legacyNotes.includes(null)) throw new Error('Incomplete Mnemo GTD import (required note returned HTTP 404)');

  const nodes = [];
  let parent = null;
  for (const altitude of ['50000', '40000', '30000']) {
    const row = horizons.split(/\r?\n/).filter(line => line.startsWith('|')).map(cells)
      .find(([level]) => level?.replace(/[,\s]/g, '').startsWith(altitude));
    if (!row?.[2]?.match(link)) throw new Error('Missing ' + altitude + ' ft horizon in Mnemo index');
    const id = 'horizon-' + altitude;
    const ref = target(row[2]);
    const linked = await get('note', { link: ref });
    if (!linked?.path || typeof linked.text !== 'string') throw new Error('Missing horizon note');
    nodes.push({ id, parent, title: label(row[2]), type: id,
      details:{ row, ref, path:linked.path, text:linked.text } });
    parent = id;
  }
  const byName = new Map();
  function register(row, type, owner) {
    const id = row.path;
    const node = { id, parent: owner, title: row.title || name(id), type };
    byName.set(folded(id.replace(/\.md$/i, '')), node);
    const key = folded(name(id));
    byName.set(key, byName.has(key) ? null : node);
    return node;
  }
  const lookup = text => byName.get(folded(target(text)));
  const orderedAreas = new Set(), orderedProjects = new Set();
  const areaNodes = [];
  for (const row of areas) {
    const node = register(row, 'area', parent);
    node.details = {path:row.path,text:await note(row.path)};
    areaNodes.push(node);
  }
  const goals = nodes.find(n => n.id === 'horizon-30000').details.text;
  const rankedSection = goals.split(/^##\s+Order\s*$/im)[1];
  const order = rankedSection?.split(/^#{1,2}\s/m)[0] ?? goals;
  for (const match of order.matchAll(/^\s*\d+[.)]\s+\**(\[\[[^\]]+\]\])/gm)) {
    const area = lookup(match[1]);
    if (area?.type === 'area') orderedAreas.add(area);
  }
  const projectNodes = projects.filter(row => row.path !== projectIndex).map(row => register(row, 'project', null));
  let area = null;
  for (const line of index.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      const section = lookup(line.slice(3));
      if (directLink.test(line.slice(3).trim()) && section?.type !== 'area') {
        throw new Error('Unresolved area in Mnemo projects index');
      }
      area = section?.type === 'area' ? section.id : null;
      if (area) orderedAreas.add(section);
    }
    const entry = line.match(/^-\s+(\[\[[^\]]+\]\])/);
    if (entry) {
      const project = lookup(entry[1]);
      if (project?.type !== 'project') throw new Error('Unresolved project in Mnemo projects index');
      project.parent = area;
      project.details = {indexPath:projectIndex, indexLine:line};
      orderedProjects.add(project);
    }
  }
  // Limit concurrent note requests on the local service.
  for (let i = 0; i < projectNodes.length; i += 6) {
    await Promise.all(projectNodes.slice(i, i + 6).map(async project => {
      const detail = await note(project.id);
      project.details = { ...project.details, path:project.id, text:detail };
      const status = detail.match(/^\s*(?:-\s*)?(?:\*\*)?Status(?:\*\*)?:(?:\*\*)?\s*(active|paused|done|someday)\b(.*)$/im);
      if (status) {
        project.state = status[1].toLowerCase();
        if (project.state === 'paused' && status[2].trim()) project.condition = status[2].trim();
      }
    }));
  }
  for (const area of areaNodes) orderedAreas.add(area);
  for (const project of projectNodes) orderedProjects.add(project);
  nodes.push(...orderedAreas, ...orderedProjects);

  const occurrences = new Map();
  let details;
  function item(type, owner, raw, state, identity = raw) {
    const title = label(raw);
    if (!title) return;
    const key = createHash('sha256').update(JSON.stringify([type, owner, identity])).digest('hex').slice(0, 24);
    const ordinal = (occurrences.get(key) || 0) + 1;
    occurrences.set(key, ordinal);
    nodes.push({ id: type + '-' + key + '-' + ordinal, parent: owner, title, type, state, details });
  }
  for (const [i, source] of lists.entries()) {
    let owner = null, header = [], section = '', group = '';
    for (const line of actions[i].split(/\r?\n/)) {
      const heading = line.match(/^(#{1,3})\s+(.+?)\s*$/);
      if (heading) {
        const title = heading[2];
        if (heading[1] === '#' || (source === 'Waiting For' && /^Waiting on a (person|trigger)$/i.test(title))) {
          group = title;
          section = '';
        } else section = title;
        owner = lookup(section)?.id ?? null;
        header = [];
      }
      details = { source, path: 'Core/' + source + '.md', section, group, line };
      const bullet = line.match(/^[-*]\s+(?:\[([ xX])\]\s+)?(.+)$/);
      if (bullet && (source === 'Someday' || source === 'Next Actions')) {
        const someday = source === 'Someday';
        item(someday ? 'someday' : 'next-action', owner, bullet[2],
          bullet[1]?.toLowerCase() === 'x' ? 'done' : someday ? 'someday' : 'active');
      }
      if (!line.startsWith('|')) { header = []; continue; }
      const values = cells(line);
      if (!header.length) { header = values.map(folded); continue; }
      if (values.every(value => /^:?-+:?$/.test(value))) continue;
      details.fields = Object.fromEntries(header.map((key,index) => [key, values[index]]));
      const field = (...names) => values[header.findIndex(h => names.includes(h))];
      if (source === 'Waiting For') {
        const who = field('person', 'item'), what = field('waiting on', 'trigger');
        if (!who || !what) throw new Error('Invalid Mnemo waiting table');
        if (header.includes('trigger')) details.trigger = what;
        else Object.assign(details, { person: who, waitingOn: what, chaseBy: field('chase by') });
        item('waiting-for', owner, who + ' — ' + what, 'waiting', [who, what]);
      }
    }
  }
  return { nodes, source: 'Mnemo' };
}

export function mergeGtdImport(existingNodes, nodes, definition) {
  const existing = new Map(existingNodes.map(n => [n.id, n]));
  const byPath = new Map();
  for (const node of existingNodes) {
    const path = node.details?.path;
    if (path && (node.type === 'area' || node.type === 'project' || node.type.startsWith('horizon-'))) {
      if (byPath.has(path)) throw Error('Conflicting GTD context paths');
      byPath.set(path,node);
    }
  }
  const ids = new Map(nodes.map(node => [node.id, existing.get(node.id)?.id || byPath.get(node.details?.path)?.id || node.id]));
  if (new Set(ids.values()).size !== nodes.length) throw Error('Conflicting imported node identity');
  const imported = nodes.map(node => {
    const type = definition.types[node.type];
    if (!type) throw Error('Unknown imported GTD type');
    const id = ids.get(node.id), previous = existing.get(id);
    if (previous && previous.type !== node.type) throw Error('Conflicting imported node identity');
    existing.delete(id);
    const merged = { state: type.initial, ...previous, ...node, id, parent: ids.get(node.parent) ?? node.parent,
      title: previous?.title || node.title, details: { ...previous?.details, ...node.details } };
    if (previous && node.state && previous.state !== node.state && !node.condition) delete merged.condition;
    return merged;
  });
  return [...existing.values(), ...imported];
}
