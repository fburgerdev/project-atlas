// The entry model: pure functions, no I/O.
//
// An entry:
//   id        string, made by Chronos
//   title     string
//   allDay    boolean
//   start     timed: ISO date-time with offset ("2026-12-08T10:00:00+01:00"); all-day: "YYYY-MM-DD"
//   end       timed: ISO date-time, after start; all-day: "YYYY-MM-DD", exclusive (the day after the last day)
//   project   string or "" (a project or area name from the brain)
//   kind      "action" (he must act) | "landscape" (it happens whether or not he acts)
//   location, notes   strings
//   guests    array of mail addresses (recorded; invites go out via Google later)
//   source    { google: "<event id>" } when it came from Google, else {}
//   created, updated  ISO date-times

import { randomUUID } from 'node:crypto';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = ['action', 'landscape'];
const MAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const str = (v, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function validDate(s) {
  if (!DATE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

function validDateTime(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) && !isNaN(new Date(s));
}

export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Turns input into a clean entry, or throws an Error saying what is wrong.
export function normalise(input, prev = null, now = new Date()) {
  const e = { ...(prev || {}), ...(input || {}) };
  const out = {
    id: prev?.id || str(e.id, 80) || randomUUID(),
    title: str(e.title, 300),
    allDay: !!e.allDay,
    start: str(e.start, 40),
    end: str(e.end, 40),
    project: str(e.project, 120),
    kind: KINDS.includes(e.kind) ? e.kind : 'landscape',
    location: str(e.location, 500),
    notes: str(e.notes, 10000),
    guests: Array.isArray(e.guests) ? [...new Set(e.guests.map((g) => str(g, 200).toLowerCase()).filter(Boolean))] : [],
    source: e.source && typeof e.source === 'object' ? { ...(e.source.google ? { google: String(e.source.google) } : {}) } : {},
    created: prev?.created || str(e.created, 40) || now.toISOString(),
    updated: now.toISOString(),
  };
  if (!out.title) throw new Error('an entry needs a title');
  if (out.allDay) {
    if (!validDate(out.start)) throw new Error('an all-day entry needs a start date (YYYY-MM-DD)');
    if (!out.end) out.end = addDays(out.start, 1);
    if (!validDate(out.end) || out.end <= out.start) throw new Error('the end date must come after the start date');
  } else {
    if (!validDateTime(out.start)) throw new Error('a timed entry needs a start time');
    if (!out.end) out.end = new Date(new Date(out.start).getTime() + 3600_000).toISOString();
    if (!validDateTime(out.end) || new Date(out.end) <= new Date(out.start)) throw new Error('the end must come after the start');
  }
  const bad = out.guests.find((g) => !MAIL.test(g));
  if (bad) throw new Error(`"${bad}" is not a mail address`);
  return out;
}

// Instant range an entry covers, in ms. All-day dates are taken in the given time zone offset-free (local midnight via Date parsing).
export function span(e) {
  if (e.allDay) return [new Date(e.start + 'T00:00:00').getTime(), new Date(e.end + 'T00:00:00').getTime()];
  return [new Date(e.start).getTime(), new Date(e.end).getTime()];
}

// Entries overlapping [from, to) (ISO dates or date-times), sorted by start.
export function inRange(entries, from, to) {
  const f = new Date(validDate(from) ? from + 'T00:00:00' : from).getTime();
  const t = new Date(validDate(to) ? to + 'T00:00:00' : to).getTime();
  return entries
    .filter((e) => { const [s, en] = span(e); return s < t && en > f; })
    .sort((a, b) => span(a)[0] - span(b)[0] || (b.allDay - a.allDay) || a.title.localeCompare(b.title));
}

// Projects and areas from the brain's Projects Index: "## [[Area]]" headings and "- [[Project]] — …" lines.
export function parseProjectsIndex(md) {
  const out = [];
  let area = '';
  for (const line of String(md).split(/\r?\n/)) {
    const h = line.match(/^##\s+\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/);
    if (h) { area = h[1].trim(); out.push({ name: area, area: '', kind: 'area' }); continue; }
    if (/^##\s/.test(line)) { area = ''; continue; }
    const p = line.match(/^\s*-\s+(?:\*\*\[delegated\]\*\*\s+)?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/);
    if (p) out.push({ name: p[1].trim(), area, kind: 'project' });
  }
  return out;
}

// A Google Calendar event as an entry (or null for cancelled / unusable ones).
export function fromGoogle(ev) {
  if (!ev || ev.status === 'cancelled') return null;
  const allDay = !!ev.start?.date;
  const start = allDay ? ev.start.date : ev.start?.dateTime;
  const end = allDay ? ev.end?.date : ev.end?.dateTime;
  if (!start) return null;
  return {
    title: ev.summary || '(no title)',
    allDay,
    start,
    end,
    location: ev.location || '',
    notes: ev.description || '',
    guests: (ev.attendees || []).filter((a) => !a.self && a.email).map((a) => a.email),
    kind: 'landscape',
    source: { google: ev.id },
  };
}

// iCalendar feed of all entries, for any calendar app that subscribes to a URL.
export function toICS(entries, now = new Date()) {
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const utc = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const fold = (line) => line.length <= 74 ? line : line.match(/.{1,74}/g).join('\r\n ');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Chronos//EN', 'X-WR-CALNAME:Chronos'];
  for (const e of entries) {
    lines.push('BEGIN:VEVENT', `UID:${e.id}@chronos`, `DTSTAMP:${utc(now.toISOString())}`);
    if (e.allDay) lines.push(`DTSTART;VALUE=DATE:${e.start.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${e.end.replace(/-/g, '')}`);
    else lines.push(`DTSTART:${utc(e.start)}`, `DTEND:${utc(e.end)}`);
    lines.push(fold(`SUMMARY:${esc(e.title)}`));
    if (e.location) lines.push(fold(`LOCATION:${esc(e.location)}`));
    const desc = [e.project && `Project: ${e.project}`, e.notes].filter(Boolean).join('\n\n');
    if (desc) lines.push(fold(`DESCRIPTION:${esc(desc)}`));
    if (e.project) lines.push(fold(`CATEGORIES:${esc(e.project)}`));
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
