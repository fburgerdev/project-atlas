// What Hermes knows from the brain: the active projects and areas with their goal lines,
// which Core file mentions a sender's address (or, for organisations, their domain), the
// field lines of those files, and the open Waiting For rows. Read from the vault folder Atlas
// passes ({brain}); Hermes never writes there (Hestia files the Waiting For changes).

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'web.de', 'gmx.de', 'gmx.net', 'outlook.com', 'outlook.de', 'hotmail.com', 'hotmail.de', 'yahoo.com', 'yahoo.de', 'icloud.com', 'me.com', 'posteo.de', 't-online.de', 'mailbox.org', 'proton.me', 'protonmail.com', 'live.de', 'live.com', 'aol.com', 'freenet.de', 'smail.uni-koeln.de', 'uni-koeln.de']);
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const mdFiles = (dir) => {
  try { return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.md')).map((d) => path.join(dir, d.name)); } catch { return []; }
};
const nameOf = (file) => path.basename(file, '.md');

// The lines of a note that say who or what it is: its field lines (role:, Status:, Open
// threads:, goal: …) and, failing those, its first lines. At most `max` characters.
export function fieldLines(text, max = 700) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const fields = lines.filter((l) => /^[\w ]{2,24}:\s\S/.test(l) && !/^(https?|see)\b/i.test(l));
  const pick = (fields.length ? fields : lines.filter((l) => !l.startsWith('#'))).join(' · ');
  return pick.length > max ? `${pick.slice(0, max - 1)}…` : pick;
}

const goalOf = (text) => {
  const m = /^goal:\s*(.+)$/im.exec(String(text || ''));
  return m ? m[1].trim().slice(0, 200) : '';
};

// The rows of "Waiting on a person" in Waiting For.md: { n, section, person, waitingOn, chaseBy, line }.
// `line` is the row exactly as it stands, so Hestia can find it again.
export function parseWaitingFor(text) {
  const rows = [];
  let inPerson = false;
  let section = '';
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (/^#\s/.test(line)) { inPerson = /waiting on a person/i.test(line); section = ''; continue; }
    if (/^##\s/.test(line)) { section = line.replace(/^##\s+/, '').trim(); continue; }
    if (!inPerson || !section || !line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 3 || !cells[0].replace(/[-:\s]/g, '') || /^person$/i.test(cells[0])) continue;
    rows.push({ n: rows.length + 1, section, person: cells[0], waitingOn: cells[1], chaseBy: cells[2], line });
  }
  return rows;
}

// The headings under "Waiting on a person", in order.
export function waitingSections(text) {
  const out = [];
  let inPerson = false;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^#\s/.test(line)) inPerson = /waiting on a person/i.test(line);
    else if (inPerson && /^##\s/.test(line)) out.push(line.replace(/^##\s+/, '').trim());
  }
  return out;
}

// Pure: builds the index from { file name: text } maps, so it can be tested without a vault.
export function buildIndex({ projects = [], areas = [], files = {}, goals = {}, waitingFor = '' }) {
  const byEmail = new Map();
  const byDomain = new Map();
  const add = (map, key, name) => { const list = map.get(key) || []; if (!list.includes(name)) list.push(name); map.set(key, list); };
  for (const [name, text] of Object.entries(files)) {
    for (const raw of String(text).match(EMAIL) || []) {
      const email = raw.toLowerCase().replace(/[.]+$/, '');
      add(byEmail, email, name);
      const domain = email.split('@')[1];
      if (domain && !FREE_MAIL.has(domain)) add(byDomain, domain, name);
    }
  }
  return {
    projects, areas, byEmail, byDomain, files, goals,
    waiting: parseWaitingFor(waitingFor),
    sections: waitingSections(waitingFor),
  };
}

export function whoIs(index, email) {
  const e = String(email || '').toLowerCase();
  if (!e) return [];
  const direct = index.byEmail.get(e);
  if (direct) return direct;
  const domain = e.split('@')[1] || '';
  return index.byDomain.get(domain) || [];
}

// A WhatsApp sender has a name, not an address: the files whose name (the part before " (")
// is that name, or, for a one-word name, begins with it when only one file fits.
export function whoIsNamed(index, name) {
  const n = String(name || '').trim().toLowerCase();
  if (n.length < 3) return [];
  const names = Object.keys(index.files || {});
  const base = (f) => f.split(' (')[0].trim().toLowerCase();
  const exact = names.filter((f) => base(f) === n);
  if (exact.length) return exact;
  if (/\s/.test(n)) return [];
  const first = names.filter((f) => base(f).split(/\s+/)[0] === n);
  return first.length === 1 ? first : [];
}

// What the notes say about these files, for the AI: "Name: field lines" each.
export function notesAbout(index, names) {
  return (names || []).slice(0, 3).map((n) => `${n}: ${fieldLines(index.files?.[n])}`);
}

export function loadBrain(root, contacts) {
  if (!root || !existsSync(path.join(root, 'Core'))) return buildIndex({});
  const core = path.join(root, 'Core');
  const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
  const projectFiles = mdFiles(path.join(core, 'Projects')).filter((f) => nameOf(f) !== 'Projects Index');
  const areaFiles = mdFiles(path.join(core, 'Areas'));
  const files = {};
  const goals = {};
  for (const dir of ['People', 'Organizations', 'Projects', 'Areas']) {
    for (const f of mdFiles(path.join(core, dir))) files[nameOf(f)] = read(f);
  }
  for (const person of contacts || []) {
    if (person.type !== 'person') continue;
    const name = person.aliases[0] || person.title;
    const context = (files[name] || '').split('\n').filter(line => !/^[-*\s]*(?:e-?mail|mail|phone|last contacted|aliases?)\**:/i.test(line));
    files[name] = ['Hermes: ' + person.id, 'Email: ' + person.emails.join(', '), 'Phone: ' + person.phones.join(', '), ...context].join('\n');
  }
  for (const f of [...projectFiles, ...areaFiles]) goals[nameOf(f)] = goalOf(files[nameOf(f)]);
  return buildIndex({
    projects: projectFiles.map(nameOf),
    areas: areaFiles.map(nameOf),
    files,
    goals,
    waitingFor: read(path.join(core, 'Waiting For.md')),
  });
}
