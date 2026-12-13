import { createHash } from 'node:crypto';
import { validDate, addDays } from './model.mjs';

export const hash = (value) => createHash('sha256').update(value).digest('hex');
const marker = /<!--chronos:([A-Za-z0-9+/=]+)-->\s*$/;
const keys = {
  when: ['when', 'date', 'chase by'],
  title: ['what', 'entry', 'event', 'description', 'waiting on', 'action'],
  project: ['project', 'area / project', 'assignment'],
  kind: ['type', 'kind'],
};
function columns(line) {
  const tokens =
    line
      .trim()
      .slice(1, -1)
      .match(/\\.|\[\[[^\]]*\]\]|\||[^\\|[]+|./g) || [];
  const cells = [''];
  for (const token of tokens) {
    if (token === '|') cells.push('');
    else cells[cells.length - 1] += token;
  }
  return cells;
}
const plain = (s) => s.trim().replace(/\\\|/g, '|');
const cell = (value) =>
  String(value)
    .replace(/\r?\n/g, ' ')
    .replace(/(?<!\\)\|/g, '\\|');
const dmy = /(\d{2})-(\d{2})-(\d{4})/g;
const isoDates = (text) => text.replace(dmy, '$3-$2-$1');
// Imported Waiting For dates can carry a Markdown footnote or provenance.
// Keep the original label on the read-only row, including any quoted date.
export function chaseSchedule(text) {
  const match = text.trim().match(/^(\d{2}-\d{2}-\d{4}|\d{4}-\d{2}-\d{2})(?:\\?\*|\s+\([^()]*\))$/);
  return schedule(match ? match[1] : text);
}
export function schedule(text) {
  const times = text
    .trim()
    .replace(/^(on|by|from)\s+/i, '')
    .split(/\s+to\s+/);
  if (
    times.length === 2 &&
    times.every((t) => /^\d{4}-\d\d-\d\dT/.test(t) && Number.isFinite(Date.parse(t))) &&
    Date.parse(times[1]) > Date.parse(times[0])
  )
    return { start: times[0], end: times[1], allDay: false };
  const match = isoDates(text.trim()).match(
    /^(?:(on|by|from)\s+)?(\d{4}-\d\d-\d\d)(?:\s+(\d\d:\d\d)|\s+(?:to|–|-)\s+(\d{4}-\d\d-\d\d))?$/i,
  );
  if (!match || !validDate(match[2]) || (match[4] && !validDate(match[4])))
    return { start: '', end: '', allDay: true };
  if (!match[3]) return { allDay: true, start: match[2], end: addDays(match[4] || match[2], 1) };
  const wall = match[2] + 'T' + match[3] + ':00';
  const instant = new Date(wall + 'Z');
  if (isNaN(instant)) return { start: '', end: '', allDay: false };
  const offset = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Berlin', timeZoneName: 'longOffset' })
    .formatToParts(instant)
    .find((v) => v.type === 'timeZoneName')
    .value.slice(3);
  const start = wall + offset;
  return { allDay: false, start, end: new Date(Date.parse(start) + 3600000).toISOString() };
}

export function document(text, chase = false) {
  const lines = text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) || [];
  const rows = new Map(),
    counts = new Map();
  let head,
    firstTable,
    section = '';
  for (const [i, line] of lines.entries()) {
    if (/^#{1,4} /.test(line))
      section = line
        .trim()
        .replace(/^#+\s*/, '')
        .replace(/\[\[|\]\]/g, '');
    if (!/^\s*\|.*\|\s*$/.test(line)) {
      head = null;
      continue;
    }
    const cells = columns(line);
    if (!head) {
      const names = cells.map((c) => plain(c).toLowerCase());
      const idx = Object.fromEntries(
        Object.entries(keys).map(([k, aliases]) => [k, names.findIndex((n) => aliases.includes(n))]),
      );
      if (idx.title >= 0 && idx.when >= 0 && (!chase || names[idx.when] === 'chase by')) {
        head = idx;
        if (chase) head.person = names.indexOf('person');
        firstTable ||= { head, count: cells.length, after: i + 1 };
      }
      continue;
    }
    if (head === firstTable.head) firstTable.after = i + 1;
    const value = (k) => plain(cells[head[k]] || '');
    if (/^:?-+/.test(value('when')) || !value('when')) continue;
    const desc = value('title'),
      m = desc.match(marker);
    let meta = {};
    if (m) meta = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
    const visibleTitle = desc.replace(marker, '').trimEnd();
    const title =
      meta.visibleTitle === visibleTitle && typeof meta.title === 'string' ? meta.title : visibleTitle;
    const fingerprint = hash(line.trim()),
      n = counts.get(fingerprint) || 0;
    counts.set(fingerprint, n + 1);
    const id = meta.id || (chase ? 'chase-' : 'row-') + fingerprint.slice(0, 24) + '-' + n;
    if (typeof id !== 'string' || !/^[-\w]{1,120}$/.test(id) || Object.hasOwn(Object.prototype, id)) throw new Error('Invalid Chronos identity in calendar');
    if (rows.has(id)) throw new Error('Duplicate Chronos identity in calendar');
    const when = value('when'),
      project = head.project < 0 ? meta.project || '' : value('project').replace(/^\[\[(.*)\]\]$/, '$1');
    const legacyKind = value('kind').toLowerCase();
    const entry = {
      location: '',
      notes: '',
      guests: [],
      source: {},
      ...meta,
      id,
      title,
      when,
      ...(meta.when === when && meta.start
        ? { start: meta.start, end: meta.end, allDay: meta.allDay }
        : chase ? chaseSchedule(when) : schedule(when)),
      project: chase ? section : project,
      ...(chase && head.person >= 0 && { person: value('person') }),
      kind: legacyKind === 'action' ? 'task' : legacyKind || meta.kind || (chase ? 'task' : 'commitment'),
      relation: when.match(/^(by|from|on)\s/i)?.[1].toLowerCase() || meta.relation || 'on',
      readOnly: chase,
    };
    rows.set(id, { entry, i, cells, head });
  }
  const byLine = new Map([...rows.values()].map((row) => [row.i, row]));
  function encode(entry, head, row) {
    const meta = { ...entry };
    delete meta.title;
    delete meta.visibleTitle;
    delete meta.readOnly;
    if (head.project >= 0) delete meta.project;
    if (/[\r\n]/.test(entry.title)) {
      meta.title = entry.title;
      meta.visibleTitle = plain(cell(entry.title));
    }
    const tag = ' <!--chronos:' + Buffer.from(JSON.stringify(meta)).toString('base64') + '-->';
    const title =
      row && row.entry.title === entry.title
        ? row.cells[head.title].trim().replace(marker, '').trimEnd()
        : cell(entry.title);
    return {
      when: cell(entry.when),
      title: title + tag,
      project: entry.project ? cell(entry.project) : '',
      kind: entry.kind,
    };
  }
  function insert(entries) {
    if (!entries.length) return text;
    const nl = text.includes('\r\n') ? '\r\n' : '\n',
      out = [...lines];
    const table = firstTable || {
      head: { when: 0, title: 1, project: 2, kind: 3 },
      count: 4,
      after: out.length,
    };
    if (!firstTable) {
      if (out.length) out.push(nl);
      out.push('| When | What | Project | Type |' + nl, '| --- | --- | --- | --- |' + nl);
      table.after = out.length;
    }
    const existing = [...rows.values()].filter((r) => r.head === table.head);
    const sorted = [...entries].sort((a, b) => (a.start || '~').localeCompare(b.start || '~'));
    for (const entry of sorted.reverse()) {
      const values = encode(entry, table.head);
      const cells = Array(table.count).fill('');
      for (const [k, index] of Object.entries(table.head)) if (index >= 0) cells[index] = values[k];
      const at = existing.find((r) => entry.start && r.entry.start > entry.start)?.i ?? table.after;
      out.splice(at, 0, '| ' + cells.join(' | ') + ' |' + nl);
    }
    return out.map((line, i) => (i < out.length - 1 && !/[\r\n]$/.test(line) ? line + nl : line)).join('');
  }
  return {
    entries: [...rows.values()].map((r) => r.entry),
    insert,
    identify() {
      return lines
        .map((line, i) => {
          const row = byLine.get(i);
          if (!row || marker.test(row.cells[row.head.title].trim())) return line;
          const cells = [...row.cells];
          const idTag =
            ' <!--chronos:' + Buffer.from(JSON.stringify({ id: row.entry.id })).toString('base64') + '-->';
          cells[row.head.title] = cells[row.head.title].replace(/\s*$/, (suffix) => idTag + suffix);
          return line.replace(/\|.*\|/, () => '|' + cells.join('|') + '|');
        })
        .join('');
    },
    edit(id, entry) {
      const row = rows.get(id);
      if (!entry) {
        if (row) lines.splice(row.i, 1);
        return lines.join('');
      }
      if (!row) return insert([entry]);
      const values = encode(entry, row.head, row);
      {
        const { cells, head, i } = row;
        for (const [key, index] of Object.entries(head))
          if (index >= 0 && (key === 'title' || entry[key] !== row.entry[key])) {
            cells[index] = cells[index].replace(/^(\s*)[\s\S]*?(\s*)$/, (_, a, b) => a + values[key] + b);
          }
        lines[i] = lines[i].replace(/\|.*\|/, () => '|' + cells.join('|') + '|');
        return lines.join('');
      }
    },
  };
}
