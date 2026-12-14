import { outbound } from './outbound.mjs';
import { schedule } from './calendar.mjs';
import { normalise } from './model.mjs';
import { atlasBase, sourceNames } from './sources.mjs';

export const fail = (status, message) => Object.assign(new Error(message), { status });
const allowed = [
  'recurrence',
  'title',
  'start',
  'end',
  'allDay',
  'when',
  'relation',
  'project',
  'assignment',
  'assignments',
  'kind',
  'location',
  'notes',
];
function desired(old, req, id) {
  if (req.op === 'delete') return null;
  const changes = req.changes || {};
  if (Array.isArray(changes) || typeof changes !== 'object') throw fail(400, 'changes must be an object');
  for (const k of Object.keys(changes)) if (!allowed.includes(k)) throw fail(400, 'Unknown field ' + k);
  const e = {
    kind: 'commitment',
    relation: 'on',
    location: '',
    notes: '',
    guests: [],
    project: '',
    ...old,
    ...changes,
    id,
  };
  if (Object.hasOwn(changes, 'assignments')) {
    const choices = changes.assignments;
    if (!choices || Array.isArray(choices) || typeof choices !== 'object') throw fail(400, 'Invalid assignments');
    e.assignments = { ...old?.assignments };
    for (const [source, value] of Object.entries(choices)) {
      if (!sourceNames.includes(source)) throw fail(400, 'Unknown assignment source');
      if (value === null) { delete e.assignments[source]; continue; }
      const ids = Array.isArray(value) ? value : [value];
      if (!ids.length || ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 200))
        throw fail(400, 'Invalid assignment id');
      e.assignments[source] = Array.isArray(value) ? [...new Set(ids)] : value;
    }
  }
  if (changes.when && typeof changes.when !== 'string') throw fail(400, 'Invalid when');
  if (changes.when && !changes.start) Object.assign(e, schedule(changes.when));
  if (changes.start && changes.allDay === undefined) e.allDay = /^\d{4}-\d\d-\d\d$/.test(changes.start);
  if (!['task', 'commitment', 'landscape'].includes(e.kind) || !['on', 'by', 'from'].includes(e.relation))
    throw fail(400, 'Invalid type or date relation');
  for (const k of ['when', 'title', 'project', 'location', 'notes'])
    if (e[k] !== undefined && typeof e[k] !== 'string') throw fail(400, 'Invalid ' + k);
  if (!e.title?.trim() || /[\r\n]/.test(e.title + e.project + (e.when || '')))
    throw fail(400, 'Invalid calendar row');
  if (e.start) {
    let n;
    try {
      n = normalise(e);
    } catch (err) {
      throw fail(400, err.message);
    }
    Object.assign(e, { start: n.start, end: n.end, allDay: n.allDay });
    if (!e.when || changes.start) e.when = displayWhen(e);
  } else if (!e.when) throw fail(400, 'A date or date description is required');
  if (changes.relation)
    e.when =
      (changes.relation === 'on' ? '' : changes.relation + ' ') + e.when.replace(/^(on|by|from)\s+/i, '');
  return e;
}
function displayWhen(e) {
  if (!e.allDay) return e.start + ' to ' + e.end;
  const through = new Date(Date.parse(e.end) - 86400000).toISOString().slice(0, 10);
  return through === e.start ? e.start : e.start + ' to ' + through;
}

export function calendarService({dir, core, provider, lookups = async () => ({}), atlas = atlasBase(), peer, now}) {
  return outbound({dir, core, provider, lookups, atlas, peer, now}, desired);
}
