import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DATA_DIR, log } from './config.js';
import { reconcile } from './clarifications.js';

const activation = path.join(DATA_DIR, 'athena-waiting-active');
export const active = () => fs.existsSync(activation);

async function baseUrl(config) {
  if (config.athena?.url || process.env.ATHENA_URL) return config.athena?.url || process.env.ATHENA_URL;
  const atlas = process.env.ATLAS_URL || config.atlas?.url || config.vault?.atlasUrl || 'http://127.0.0.1:4700';
  if (atlas === 'off') return 'http://127.0.0.1:4760';
  let lookup;
  try { lookup = await fetch(new URL('/api/discovery/athena', atlas), { redirect: 'error', signal: AbortSignal.timeout(3000) }); }
  catch (error) {
    if (process.env.ATLAS_URL || config.atlas?.url || config.vault?.atlasUrl) throw error;
    return 'http://127.0.0.1:4760';
  }
  if (!lookup.ok) throw new Error('Atlas cannot resolve the Athena owner (' + lookup.status + ')');
  return (await lookup.json()).url;
}

export async function refresh(config) {
  const url = await baseUrl(config);
  const response = await fetch(new URL('api/waiting/work', url), { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Athena waiting work returned ' + response.status);
  const { requests, resolutions } = await response.json();
  if (!Array.isArray(requests) || !Array.isArray(resolutions)) throw new Error('Invalid Athena waiting work');
  const pending = new Map();
  for (const r of resolutions) {
    if (!r || ['id', 'section', 'person', 'waitingOn', 'line'].some(k => typeof r[k] !== 'string' || !r[k])) throw new Error('Invalid Athena resolution');
    // Same cell boundaries as Athena's parseRows. Its raw line (including
    // trailing whitespace) remains the identifier the writer must find.
    const cells = r.line.trimEnd().slice(1).match(/(?:\[\[[^\]]*\]\]|\\.|[^|\\])*\|/g);
    if (!r.line.startsWith('|') || /[\r\n]/.test(r.line) || !cells || cells.length < 3
      || cells[0].slice(0, -1).trim() !== r.person || cells[1].slice(0, -1).trim() !== r.waitingOn
      || /^(person|[-:\s]+)$/i.test(r.person)) throw new Error('Invalid Athena row');
    if (pending.has(r.id) && pending.get(r.id).line !== r.line) throw new Error('Conflicting Athena resolutions');
    if (pending.has(r.id) && pending.get(r.id).section !== r.section) throw new Error('Conflicting Athena sections');
    pending.set(r.id, r);
  }
  reconcile('athena', requests);
  if (!active()) fs.writeFileSync(activation, 'active\n');
  const receipts = path.join(DATA_DIR, 'athena-applied');
  fs.mkdirSync(receipts, { recursive: true });
  const receipt = id => path.join(receipts, createHash('sha256').update(id).digest('hex'));
  const acknowledge = async (id, result) => {
    const ack = await fetch(new URL('api/waiting/applied', url), { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, result }), signal: AbortSignal.timeout(10000) });
    if (!ack.ok) throw new Error('Athena acknowledgement returned ' + ack.status);
  };
  for (const id of pending.keys()) {
    if (!fs.existsSync(receipt(id))) continue;
    pending.delete(id);
    try { await acknowledge(id, fs.readFileSync(receipt(id), 'utf8')); }
    catch (err) { log(`waiting for: acknowledgement of ${id} will retry: ${err.message}`); }
  }
  return {
    list: () => [...pending.values()].map(r => ({ ...r, kind: 'resolution' })),
    done: async (id, result) => {
      if (!['removed', 'gone'].includes(result)) return;
      fs.writeFileSync(receipt(id) + '.tmp', result);
      fs.renameSync(receipt(id) + '.tmp', receipt(id));
      await acknowledge(id, result);
    },
  };
}
