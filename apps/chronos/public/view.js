import { addDaysLocal, parseYmd, weekStart, ymd, hm } from './layout.js';

export const sources = ['athena', 'agora'];
const list = (value) => (Array.isArray(value) ? value : [value]).filter(v => v != null && v !== '').map(String);
export const readable = (text) => String(text ?? '').replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, name, alias) => alias || name);
export const kindOf = (entry) => {
  if (entry.id.startsWith('chase-') || (entry.readOnly && !entry.legacy)) return 'follow-up';
  return entry.kind === 'action' ? 'task' : entry.kind || 'commitment';
};
export function visibleDays(anchor, view) {
  const first = view === 'week' ? weekStart(anchor) : parseYmd(ymd(anchor));
  return Array.from({ length: view === 'week' ? 7 : 1 }, (_, i) => addDaysLocal(first, i));
}

export function hierarchy(source) {
  const nodes = new Map((source?.nodes || []).map(n => [String(n.id), n]));
  const parents = (id) => {
    const n = nodes.get(id);
    return [...new Set([...list(n?.parentId), ...list(n?.parentIds)])].filter(p => nodes.has(p));
  };
  const ancestors = new Map();
  function lineage(id) {
    if (ancestors.has(id)) return ancestors.get(id);
    const visited = new Set(), queue = [id];
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i];
      if (visited.has(current) || !nodes.has(current)) continue;
      visited.add(current);
      queue.push(...parents(current));
    }
    ancestors.set(id, visited);
    return visited;
  }
  // Existing vault rows may carry only a project name. Join only an unambiguous title.
  const byName = new Map();
  for (const [id, n] of nodes) {
    const name = n.title?.trim().toLowerCase();
    byName.set(name, byName.has(name) ? null : id);
  }
  function assigned(entry, sourceName) {
    const ids = list(entry.assignments?.[sourceName]);
    if (ids.length || sourceName !== 'athena') return ids;
    return list(byName.get(readable(entry.project).trim().toLowerCase()));
  }
  function branch(id) {
    const chain = [...lineage(id)];
    return chain.find(key => nodes.get(key).type === 'area') || chain.find(key => !parents(key).length) || id;
  }
  function pathLabel(id) {
    const path = [], seen = new Set();
    while (nodes.has(id) && !seen.has(id)) {
      seen.add(id);
      path.unshift(nodes.get(id).title);
      id = parents(id)[0];
    }
    return path.join(' › ');
  }
  return { enabled: source?.enabled === true, nodes, lineage, assigned, branch, pathLabel };
}

export function matches(entry, trees, filters, chase) {
  if (!chase && kindOf(entry) === 'follow-up') return false;
  return sources.every(s => !trees[s].enabled || !filters[s] ||
    trees[s].assigned(entry, s).some(id => trees[s].lineage(id).has(filters[s])));
}

export function tint(entry, source, trees) {
  const tree = trees[source];
  if (!tree?.enabled) return null;
  const ids = tree.assigned(entry, source).filter(id => tree.nodes.has(id)).sort();
  if (!ids.length) return null;
  const key = source === 'athena' ? tree.branch(ids[0]) : ids[0];
  let hash = 0;
  for (const ch of key) hash = (Math.imul(31, hash) + ch.charCodeAt(0)) >>> 0;
  return ['var(--sea)','var(--lilac)','var(--moon)','color-mix(in srgb, var(--sea), var(--moon))',
    'color-mix(in srgb, var(--lilac), var(--sea))'][hash % 5];
}

export function dayEntries(entries, day) {
  const date = ymd(day), next = addDaysLocal(day, 1);
  const items = { allDay: [], tasks: [], timed: [] };
  for (const e of entries) {
    if (!e.start) continue;
    const task = ['task', 'follow-up'].includes(kindOf(e));
    if (task) {
      // The backend can supply an inferred end. A due time stays a point on its start date.
      if ((e.allDay ? e.start : ymd(new Date(e.start))) === date) items.tasks.push(e);
    } else if (e.allDay) {
      if (e.start <= date && date < e.end) items.allDay.push(e);
    } else {
      const start = new Date(e.start), end = new Date(e.end);
      if (!(start < next && end > day && start < end)) continue;
      const minute = d => d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
      const from = start < day ? 0 : minute(start);
      const to = end >= next ? 1440 : minute(end);
      // A repeated hour can make the end clock time earlier than the start.
      items.timed.push({ entry: e, from, to: Math.max(from + 1, to) });
    }
  }
  items.tasks.sort((a, b) => Number(b.allDay) - Number(a.allDay) || Date.parse(a.start) - Date.parse(b.start) || a.title.localeCompare(b.title));
  return items;
}

export function whenLabel(e) {
  if (!e.start) return e.when || 'Date unspecified';
  const date = d => d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const start = e.allDay ? parseYmd(e.start) : new Date(e.start);
  const first = date(start) + (e.allDay ? '' : ' · ' + hm(start));
  if (['task', 'follow-up'].includes(kindOf(e))) return relationLabel(e) + ' ' + first;
  const end = e.allDay ? addDaysLocal(parseYmd(e.end), -1) : new Date(e.end);
  if (e.allDay && ymd(start) === ymd(end)) return first + ' · All day';
  const last = ymd(start) === ymd(end) ? hm(end) : date(end) + (e.allDay ? '' : ' · ' + hm(end));
  return first + ' – ' + last;
}
export function relationLabel(e) {
  if (kindOf(e) === 'follow-up') return 'Chase by';
  return { by: 'Due by', from: 'From', on: 'On' }[e.relation] || 'On';
}
