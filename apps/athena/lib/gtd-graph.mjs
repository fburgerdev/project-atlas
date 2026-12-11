import { createHash } from 'node:crypto';

const horizonIndex = 'Core/Horizons/Horizons Index.md';
const projectIndex = 'Core/Projects/Projects Index.md';
const lists = ['Next Actions', 'Waiting For', 'Calendar', 'Someday'];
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
    if (response.status === 404 && optional) return null;
    if (!response.ok) throw new Error('Mnemo ' + route + ' returned HTTP ' + response.status);
    return response.json();
  }
  async function note(path, optional) {
    const data = await get('note', { path }, optional);
    if (optional && data === null) return '';
    if (typeof data?.text !== 'string') throw new Error('Missing Mnemo note text');
    return data.text;
  }
  async function catalog(prefix) {
    const { notes } = await get('list', { prefix });
    if (!Array.isArray(notes)) throw new Error('Missing Mnemo note list');
    return notes.filter(row => row.path.startsWith(prefix + '/') && row.path.endsWith('.md'));
  }
  const [horizons, index, actions, areas, projects] = await Promise.all([
    note(horizonIndex), note(projectIndex), Promise.all(lists.map(key => note('Core/' + key + '.md'))),
    catalog('Core/Areas'), catalog('Core/Projects')
  ]);

  const nodes = [];
  let parent = null;
  for (const altitude of ['50000', '40000', '30000']) {
    const row = horizons.split(/\r?\n/).filter(line => line.startsWith('|')).map(cells)
      .find(([level]) => level?.replace(/[,\s]/g, '').startsWith(altitude));
    if (!row?.[2]?.match(link)) throw new Error('Missing ' + altitude + ' ft horizon in Mnemo index');
    const id = 'horizon-' + altitude;
    const ref = target(row[2]);
    const linked = await get('note', { link: ref }, true);
    nodes.push({ id, parent, title: label(row[2]), type: id,
      details:{ row, ref, ...(linked && {path:linked.path,text:linked.text}) } });
    parent = id;
  }
  const byName = new Map();
  function register(row, type, owner) {
    const id = row.path;
    const node = { id, parent: owner, title: row.title || name(id), type };
    nodes.push(node);
    byName.set(folded(id.replace(/\.md$/i, '')), node);
    const key = folded(name(id));
    byName.set(key, byName.has(key) ? null : node);
    return node;
  }
  const lookup = text => byName.get(folded(target(text)));
  for (const row of areas) {
    const node = register(row, 'area', parent);
    node.details = {path:row.path,text:await note(row.path,true)};
  }
  const projectNodes = projects.filter(row => row.path !== projectIndex).map(row => register(row, 'project', null));
  let area = null;
  for (const line of index.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      const section = lookup(line.slice(3));
      area = section?.type === 'area' ? section.id : null;
    }
    const entry = line.match(/^-\s+(\[\[[^\]]+\]\])/);
    if (entry) {
      const project = lookup(entry[1]);
      if (project?.type !== 'project') throw new Error('Unresolved project in Mnemo projects index');
      project.parent = area;
    }
  }
  // Limit concurrent note requests on the local service.
  for (let i = 0; i < projectNodes.length; i += 6) {
    await Promise.all(projectNodes.slice(i, i + 6).map(async project => {
      const detail = await note(project.id, true);
      project.details = { path:project.id, text:detail };
      const status = detail.match(/^\s*(?:-\s*)?(?:\*\*)?Status:(?:\*\*)?\s*(active|paused|done|someday)\b/im);
      if (status) project.state = status[1].toLowerCase();
    }));
  }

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
      if (/^#{1,2}\s/.test(line)) {
        if (line.startsWith('# ')) group = line.slice(2);
        section = line.startsWith('## ') ? line.slice(3) : '';
        owner = line.startsWith('## ') ? lookup(line.slice(3))?.id ?? null : null;
        header = [];
      }
      details = { source, section, group, line };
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
        item('waiting-for', owner, who + ' — ' + what, 'waiting', [who, what]);
      }
      if (source === 'Calendar') {
        const when = field('when', 'date'), what = field('what', 'item', 'event', 'action');
        if (!when || !what) throw new Error('Invalid Mnemo calendar table');
        const project = field('project') || '';
        item('calendar', lookup(project)?.id ?? null, when + ' — ' + what, field('type') || 'scheduled');
      }
    }
  }
  return { nodes, source: 'Mnemo' };
}
