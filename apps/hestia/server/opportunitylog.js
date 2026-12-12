// The model can read Artifacts, but never edits it. Hestia appends only the
// decisions in the frozen batch, inside the same vault commit as the filing.
import fs from 'node:fs';
import path from 'node:path';

export const opportunityLog = 'Artifacts/Opportunities/Log.md';
const columns = '| ID | Kind | Channel | Target | Area | Purpose | Where | Outcome | Reason |';
const header = '# Opportunities Log\n\n' + columns + '\n|---|---|---|---|---|---|---|---|---|\n';
const cell = value => String(value ?? '').replace(/\s+/g,' ').trim().replaceAll('|','&#124;');

export function appendOutcomes(vault, cards) {
  if (!cards.length) return 0;
  let dir = vault;
  for (const part of ['Artifacts','Opportunities']) {
    dir = path.join(dir,part);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir);
    if (!fs.lstatSync(dir).isDirectory()) throw Error('Expected a vault directory at ' + part);
  }
  const file = path.join(vault,opportunityLog);
  const exists = fs.existsSync(file);
  if (exists && !fs.lstatSync(file).isFile()) throw Error('Expected a regular file at ' + opportunityLog);
  const previous = exists ? fs.readFileSync(file,'utf8') : '';
  if (previous.trim() && !previous.includes(columns)) throw Error('Unexpected table in ' + opportunityLog);
  const seen = new Set([...previous.matchAll(/^\|\s*([^|\r\n]+)\|/gm)].map(m => m[1].trim()));
  const rows = [];
  for (const card of cards) {
    const key = cell(card.key);
    if (!key || !['accepted','declined'].includes(card.outcome)) throw Error('Incomplete card decision in the saved batch');
    if (seen.has(key)) continue;
    const where = ['Hestia card', card.thread, new Date(card.ts).toISOString().slice(0,10)].filter(Boolean).join(' ');
    rows.push('| ' + [card.key,card.type,card.channel,card.to,card.project,card.title,where,
      card.outcome === 'declined' ? 'rejected' : 'accepted',card.reason].map(cell).join(' | ') + ' |');
    seen.add(key);
  }
  if (rows.length) {
    const prefix = !previous.trim() ? header : previous.endsWith('\n') ? '' : '\n';
    fs.appendFileSync(file,prefix + rows.join('\n') + '\n',{flag:exists ? 'a' : 'ax'});
  }
  return rows.length;
}
