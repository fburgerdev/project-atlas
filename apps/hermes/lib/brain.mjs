// What Hermes knows from the brain: the names of the active projects and areas, and which
// Core file mentions a sender's address (or, for organisations, their domain). Read from a
// clone of the vault that something else keeps current (on the Pi, Dot's copy). Hermes
// never writes there.

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'web.de', 'gmx.de', 'gmx.net', 'outlook.com', 'outlook.de', 'hotmail.com', 'hotmail.de', 'yahoo.com', 'yahoo.de', 'icloud.com', 'me.com', 'posteo.de', 't-online.de', 'mailbox.org', 'proton.me', 'protonmail.com', 'live.de', 'live.com', 'aol.com', 'freenet.de', 'smail.uni-koeln.de', 'uni-koeln.de']);
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const mdFiles = (dir) => {
  try { return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.md')).map((d) => path.join(dir, d.name)); } catch { return []; }
};
const nameOf = (file) => path.basename(file, '.md');

// Pure: builds the index from { file name: text } maps, so it can be tested without a vault.
export function buildIndex({ projects = [], areas = [], files = {} }) {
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
  return { projects, areas, byEmail, byDomain };
}

export function whoIs(index, email) {
  const e = String(email || '').toLowerCase();
  const direct = index.byEmail.get(e);
  if (direct) return direct;
  const domain = e.split('@')[1] || '';
  return index.byDomain.get(domain) || [];
}

export function loadBrain(root) {
  if (!root || !existsSync(path.join(root, 'Core'))) return buildIndex({});
  const core = path.join(root, 'Core');
  const projects = mdFiles(path.join(core, 'Projects')).map(nameOf).filter((n) => n !== 'Projects Index');
  const areas = mdFiles(path.join(core, 'Areas')).map(nameOf);
  const files = {};
  for (const dir of ['People', 'Organizations', 'Projects', 'Areas']) {
    for (const f of mdFiles(path.join(core, dir))) {
      try { files[nameOf(f)] = readFileSync(f, 'utf8'); } catch {}
    }
  }
  return buildIndex({ projects, areas, files });
}
