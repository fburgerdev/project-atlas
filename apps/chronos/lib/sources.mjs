export const sourceNames = ['athena', 'agora'];
const fold = value => String(value ?? '').normalize('NFC').trim().toLowerCase();
const tokens = value => (fold(value).match(/[\p{L}\p{N}]+/gu) || []).join(' ');

async function get(base, route, id, request) {
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Invalid Atlas service URL');
  const res = await request(id,new URL(route.slice(1), url), { redirect: 'error', signal: AbortSignal.timeout(3500),
    ...(id !== 'discover' && { headers: { 'X-Atlas-Client':'chronos' } }) });
  if (!res.ok) throw new Error(route + ' returned HTTP ' + res.status);
  return res.json();
}

async function athenaNodes(base, request) {
  const { workflows } = await get(base, '/api/trees','trees',request);
  if (!Array.isArray(workflows) || workflows.some(w => typeof w !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(w)))
    throw new Error('Invalid Athena workflows');
  return (await Promise.all(workflows.map(async workflow => {
    const tree = await get(base, '/api/trees/' + workflow,'tree',request);
    return tree.nodes.map(({ id, title, type, parent, state, details, archived }) => ({
      id, parentId: parent ?? null, title, type, workflow,
      ...(archived && {archived}), ...(type === 'waiting-for' && {state, details, archived}),
    }));
  }))).flat();
}

function validate(nodes) {
  if (!Array.isArray(nodes)) throw new Error('Invalid hierarchy');
  const ids = new Set(nodes.map(n => n.id));
  if (ids.size !== nodes.length || nodes.some(n =>
    ![n.id, n.type, n.title].every(v => typeof v === 'string' && v.trim()) ||
    (n.parentId != null && !ids.has(n.parentId)) ||
    (n.parentIds !== undefined && (!Array.isArray(n.parentIds) || n.parentIds.some(id => !ids.has(id)))) ||
    [n.aliases, n.emails].some(v => v !== undefined && (!Array.isArray(v) || v.some(s => typeof s !== 'string')))))
    throw new Error('Invalid hierarchy node');
  return nodes;
}

export const atlasBase = () => process.env.ATLAS_URL || 'http://127.0.0.1:' + (process.env.ATLAS_PORT || 4700);
export function manageLink(atlas, view) {
  try {
    const url = new URL('/#' + view, atlas);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function atlasSources(atlas = atlasBase(), request = (_id,url,init)=>fetch(url,init)) {
  const manageUrl = manageLink(atlas, 'apps');
  const locations = new Map();
  const empty = () => ({ enabled: false, nodes: [], refreshedAt: null, error: null, manageUrl });
  let snapshot = Object.fromEntries(sourceNames.map(name => [name, empty()]));
  let pending, expires = 0;
  async function refresh() {
    if (atlas === 'off') return snapshot;
    let apps;
    try {
      ({ apps } = await get(atlas, '/api/discovery','discover',request));
      if (!apps || typeof apps !== 'object' || Array.isArray(apps)) throw new Error('Invalid Atlas directory');
    } catch (e) {
      return Object.fromEntries(sourceNames.map(name => [name, { ...snapshot[name], error: 'Atlas discovery: ' + e.message }]));
    }
    // Retain the assignment key used by existing rows and saved filters.
    if (apps.hermes) apps = { ...apps, agora: apps.hermes };
    return Object.fromEntries(await Promise.all(sourceNames.map(async name => {
      if (!Object.hasOwn(apps, name)) {
        locations.delete(name);
        return [name, empty()];
      }
      const previous = locations.get(name) === apps[name] ? snapshot[name] : empty();
      locations.set(name, apps[name]);
      try {
        const nodes = validate(name === 'athena' ? await athenaNodes(apps[name],request) : (await get(apps[name], '/api/hierarchy',apps.hermes ? 'contacts' : 'people',request)).nodes);
        return [name, { enabled: true, nodes, refreshedAt: new Date().toISOString(), error: null, manageUrl }];
      } catch (e) {
        return [name, { ...previous, enabled: true, error: e.message }];
      }
    })));
  }
  return async (force = false) => {
    if (!pending && (force || Date.now() >= expires)) {
      pending = refresh().then(next => {
        expires = Date.now() + 30_000;
        snapshot = next;
        return snapshot;
      }).finally(() => { pending = null; });
    }
    return pending || snapshot;
  };
}

function hierarchy(nodes) {
  const byId = new Map(nodes.map(n => [n.id, n])), ancestors = new Map(), labels = new Map();
  for (const n of nodes) {
    const parents = new Set(), queue = [n.parentId, ...(n.parentIds || [])];
    while (queue.length) {
      const id = queue.pop(), parent = byId.get(id);
      if (!parent || id === n.id || parents.has(id)) continue;
      parents.add(id);
      queue.push(parent.parentId, ...(parent.parentIds || []));
    }
    ancestors.set(n.id, parents);
    for (const label of new Set([n.title, ...(n.aliases || [])].map(tokens).filter(Boolean))) {
      if (!labels.has(label)) labels.set(label, []);
      labels.get(label).push(n.id);
    }
  }
  const canonical = new Map(nodes.flatMap(node => (node.previousIds || []).map(id => [id,node.id])));
  const within = (id, parent) => {
    const current = canonical.get(id) || id;
    return current === parent || ancestors.get(current)?.has(parent);
  };
  function match(entry, source) {
    const project = String(entry.project || '').split('|')[0].replace(/^\[\[|\]\]$/g, '');
    const anchors = source === 'athena' ? labels.get(tokens(project)) || [] : [];
    const title = ' ' + tokens(entry.title) + ' ';
    const person = source === 'agora' ? tokens(entry.person) : '';
    const links = [...String(entry.notes || '').matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map(m => tokens(m[1]));
    const people = new Set();
    if (source === 'agora') for (const guest of entry.guests || []) {
      const matches = nodes.filter(n => n.emails?.some(e => fold(e) === fold(guest)));
      if (matches.length === 1) people.add(matches[0].id);
    }
    const matches = new Set(people), evidence = [];
    if (anchors.length === 1) matches.add(anchors[0]);
    for (const [label, ids] of labels) {
      const candidates = anchors.length ? ids.filter(id => anchors.some(parent => within(id, parent))) : ids;
      if (!candidates.length) continue;
      if (label === person || links.includes(label)) evidence.push({ candidates });
      const phrase = ' ' + label + ' ';
      for (let at = title.indexOf(phrase); at !== -1; at = title.indexOf(phrase, at + 1))
        evidence.push({ candidates, start: at, end: at + phrase.length });
    }
    // "North Park" is one mention, even if a different group or person is named "Park".
    const mentions = evidence.filter(m => m.start === undefined || !evidence.some(other =>
      other !== m && other.start <= m.start && other.end >= m.end &&
      (other.start < m.start || m.end < other.end)));
    for (const { candidates } of mentions) if (candidates.length === 1) matches.add(candidates[0]);
    for (const { candidates } of mentions) {
      if (candidates.length < 2) continue;
      const scoped = candidates.filter(id => [...matches].some(parent => within(id, parent)));
      if (scoped.length === 1) matches.add(scoped[0]);
    }
    const all = [...matches], remaining = all.filter(id => !all.some(other => ancestors.get(other)?.has(id)));
    if (remaining.length === 1) return remaining[0];
    if (source === 'athena' && anchors.length === 1) return anchors[0];
    if (remaining.length && source === 'agora' && remaining.every(id => byId.get(id).type === 'person')) return remaining;
  }
  return { match, within };
}

const indexes = new WeakMap();
export function assignEntries(rows, lookups, filters = {}) {
  const trees = {};
  for (const name of sourceNames) {
    const source = lookups[name];
    if (!source?.enabled) continue;
    if (!indexes.has(source.nodes)) indexes.set(source.nodes, hierarchy(source.nodes));
    trees[name] = indexes.get(source.nodes);
  }
  return rows.map(entry => {
    const assignments = { ...(entry.assignments || {}) };
    for (const name of sourceNames) {
      if (Object.hasOwn(assignments, name) || (name==='athena' && entry.owner==='chronos')) continue;
      const derived = trees[name]?.match(entry, name);
      if (derived) assignments[name] = derived;
    }
    return { ...entry, assignments };
  }).filter(entry => sourceNames.every(name => !filters[name] || [entry.assignments[name]].flat()
    .some(id => id === filters[name] || trees[name]?.within(id, filters[name]))));
}
