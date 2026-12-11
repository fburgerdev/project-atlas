// The active background host projects provider decisions into Core/Waiting For.md
// under the shared vault writer lock. After the first successful Athena refresh,
// Athena owns resolutions and Hermes continues supplying outgoing requests.

import fs from 'node:fs';
import path from 'node:path';
import * as brain from './brain.js';
import * as hermes from './hermes.js';
import * as athena from './athena.js';
import * as repos from './repos.js';
import { log } from './config.js';
import { dateDMY } from './util.js';

const EVERY_MS = 3 * 60_000;

const cellsOf = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
const isRow = (line) => /^\|/.test(line) && !/^\|[\s:|-]*\|?\s*$/.test(line);
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

// Pure: the file with the events applied, and a result per event:
// answered → 'removed' | 'gone' (already not there); asked → 'added' | 'exists' | 'no-section'.
export function applyEvents(text, events) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const endings = text.match(/\r?\n/g) || [];
  function spliceLines(index, count, ...added) {
    lines.splice(index, count, ...added);
    endings.splice(index, count, ...added.map(() => nl));
  }
  const results = {};
  for (const e of events) {
    if (e.kind === 'resolution') {
      let personTable = false;
      let section = '';
      const matches = [];
      for (const [i, line] of lines.entries()) {
        if (/^#\s/.test(line)) { personTable = /^#\s+waiting on a person\s*$/i.test(line); section = ''; }
        else if (/^##\s/.test(line)) section = line.replace(/^##\s+/, '').trim();
        else if (personTable && section && section === e.section && isRow(line) && line === e.line) {
          matches.push(i);
        }
      }
      if (matches.length === 1) spliceLines(matches[0], 1);
      results[e.id] = matches.length > 1 ? 'ambiguous' : matches.length ? 'removed' : 'gone';
    } else if (e.kind === 'answered') {
      let i = lines.findIndex((l) => l.trimEnd() === String(e.line || '').trimEnd());
      if (i < 0) {
        // The row was edited since Hermes read it: the same person and the same start.
        i = lines.findIndex((l) => {
          if (!isRow(l)) return false;
          const c = cellsOf(l);
          return norm(c[0]) === norm(e.person) && norm(c[1]).slice(0, 60) === norm(e.waitingOn).slice(0, 60);
        });
      }
      if (i < 0) { results[e.id] = 'gone'; continue; }
      spliceLines(i, 1);
      results[e.id] = 'removed';
    } else if (e.kind === 'asked') {
      const person = String(e.person || '').replace(/\|/g, '/').trim();
      const waitingOn = String(e.waitingOn || '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
      if (!person || !waitingOn || !e.section) { results[e.id] = 'no-section'; continue; }
      if (lines.some((l) => isRow(l) && norm(cellsOf(l)[0]) === norm(person) && norm(cellsOf(l)[1]) === norm(waitingOn))) { results[e.id] = 'exists'; continue; }
      const top = lines.findIndex((l) => /^#\s+waiting on a person/i.test(l));
      const end = (() => { const j = lines.findIndex((l, k) => k > top && /^#\s/.test(l)); return j < 0 ? lines.length : j; })();
      const head = top < 0 ? -1 : lines.findIndex((l, k) => k > top && k < end && /^##\s/.test(l) && norm(l.replace(/^##\s+/, '')) === norm(e.section));
      if (head < 0) { results[e.id] = 'no-section'; continue; }
      const row = `| ${person} | ${waitingOn} | ${e.chaseBy || ''} |`;
      // The section's table: its last line that starts with "|", before the next heading.
      let last = -1;
      for (let k = head + 1; k < end && !/^#{1,2}\s/.test(lines[k]); k++) if (lines[k].startsWith('|')) last = k;
      if (last >= 0) spliceLines(last + 1, 0, row);
      else spliceLines(head + 1, 0, '', '| Person | Waiting on | Chase by |', '|---|---|---|', row);
      results[e.id] = 'added';
    } else {
      results[e.id] = 'unknown';
    }
  }
  return { text: lines.map((line, i) => line + (endings[i] ?? (i < lines.length - 1 ? nl : ''))).join(''), results };
}

const short = (e) => String(e.person || '').replace(/\[\[|\]\]/g, '').split(' (')[0].slice(0, 40);

// One round: take Hermes's open events, file them, tell Hermes. Returns the results.
export async function fileOnce({ list = hermes.waiting, done = hermes.waitingDone, brainRepo = '', source = 'Hermes' } = {}) {
  const events = (await list()).filter((e) => e && e.id && e.state !== 'done' && !(source === 'Hermes' && e.kind === 'answered' && athena.active()));
  if (!events.length) return {};
  if (!brain.brainStatus().ready) return {};
  const vault = repos.vaultRepo(brainRepo);
  if (vault && repos.holder(vault)) return {}; // a thread changes the vault: next round
  const writer = 'Waiting For from ' + source;
  const job = repos.jobHolder(writer);
  if (vault) await repos.acquire(vault, job);
  let results;
  try {
    results = await brain.withWriter(writer, async () => {
      try {
        await brain.pullForWriting({ holderId: vault && job });
        const file = path.join(brain.brainDir(), ...brain.corePath('Waiting For.md').split('/'));
        const before = fs.readFileSync(file, 'utf8');
        const out = applyEvents(before, events);
        if (out.text !== before) {
          fs.writeFileSync(file, out.text);
          const removed = events.filter((e) => out.results[e.id] === 'removed').map(short);
          const added = events.filter((e) => out.results[e.id] === 'added').map(short);
          const what = [removed.length && `answered: ${removed.join(', ')}`, added.length && `waiting on: ${added.join(', ')}`].filter(Boolean).join('; ');
          const commit = await brain.commitAndPush({
            holderId: vault && job,
            subject: `thinking: Waiting For kept by ${source} (${what}), ${dateDMY()}`.slice(0, 200),
            body: '',
          });
          if (!commit?.commit) throw new Error('Waiting For change was not committed');
        }
        return out.results;
      } catch (err) {
        await brain.discardChanges(vault && job).catch(() => {});
        throw err;
      }
    });
  } catch (err) {
    if (/already writing the brain/.test(err.message)) return {}; // someone else writes: next round
    throw err;
  } finally {
    if (vault) repos.release(vault, job);
  }
  for (const e of events) {
    await done(e.id, results[e.id] || 'skipped').catch((err) => log(`waiting for: ${source} was not told about ${e.id}: ${err.message}`));
  }
  const n = Object.values(results).filter((r) => r === 'removed' || r === 'added').length;
  if (n) log(`waiting for: ${n} row(s) changed from ${source}`);
  return results;
}

let timer = null;
let firstRound = null;
let busy = false;
let saidDown = false;

// index.js: `mayRunHere` is link.mayRunBackground; `enabled` is whether mail goes through Hermes.
export function start({ mayRunHere = () => true, enabled = hermes.mailViaHermes, brainRepo = '', config = {} } = {}) {
  stop();
  const round = async () => {
    if (busy || !mayRunHere()) return;
    busy = true;
    try {
      try {
        const work = await athena.refresh(config);
        await fileOnce({ brainRepo, ...work, source: 'Athena' });
      } catch (err) {
        if (athena.active()) log('waiting for: ' + err.message);
      }
      if (enabled() && mayRunHere()) {
        const other = await fileOnce({ brainRepo,
          list: async () => (await hermes.waiting({})).filter(event => ['whatsapp', 'outlook'].includes(event.source)),
        }).then(() => null, error => error);
        const account = await hermes.gmailAccount();
        await fileOnce({ brainRepo,
          list: async () => (await hermes.waiting({ account })).filter(event => event.account === account && !['whatsapp', 'outlook'].includes(event.source)),
          done: (id, result) => hermes.waitingDone(id, result, account),
        });
        if (other) throw other;
      }
      saidDown = false;
    } catch (err) {
      if (!saidDown) log(`waiting for: ${err.message}`);
      saidDown = true;
    } finally { busy = false; }
  };
  timer = setInterval(round, EVERY_MS);
  timer.unref?.();
  firstRound = setTimeout(round, 60_000);
  firstRound.unref?.();
}

export function stop() {
  if (timer) clearInterval(timer);
  if (firstRound) clearTimeout(firstRound);
  firstRound = null;
  timer = null;
}
