import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { DATA_DIR, log } from './config.js';

const cache = path.join(DATA_DIR, 'chronos-origin');
let origin = '';
export const enabled = () => Boolean(origin);
export const digest = value => createHash('sha256').update(value).digest('hex');
const failure = (status, message) => Object.assign(new Error(message), { status });
function local(url, service = false) {
  const u = new URL(url);
  if (!['http:', 'https:'].includes(u.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
    || u.username || u.password || u.search || u.hash ||
    (u.pathname !== '/' && !(service && /^\/api\/apps\/chronos\/?$/.test(u.pathname)))) throw Error('Chronos requires a local service URL');
  return u.href.replace(/\/$/, '');
}

export async function discover(cfg) {
  const explicit = process.env.CHRONOS_URL || cfg.chronos?.url;
  if (cfg.chronos === false || explicit === 'off') return origin = '';
  if (explicit || cfg.chronos === true) return origin = local(explicit || 'http://127.0.0.1:4720');
  if (cfg.fake) return origin = '';
  const atlas = process.env.ATLAS_URL || cfg.atlas?.url || cfg.atlasUrl || 'http://127.0.0.1:4700';
  const lookup = p => fetch(new URL(p, local(atlas)), { redirect: 'error', signal: AbortSignal.timeout(2500) });
  try {
    const r = await lookup('/api/discovery/chronos');
    let url;
    if (r.ok) url = (await r.json()).url;
    else if (r.status === 404) {
      // Atlas-managed processes can be running before the registry has an installation.
      const data = await lookup('/api/data');
      if (!data.ok) throw Error('Atlas runner unavailable');
      const app = (await data.json()).apps?.find(a => a.name === 'chronos');
      if (app) url = 'http://127.0.0.1:' + app.port;
    } else throw Error('Atlas discovery unavailable');
    origin = url ? local(url, true) : '';
    if (origin) fs.writeFileSync(cache, origin);
    else fs.rmSync(cache, { force: true });
  } catch {
    // A coordinator outage must never switch a calendar back to direct Google writes.
    if (!origin && fs.existsSync(cache)) origin = local(fs.readFileSync(cache, 'utf8'), true);
    if (!origin && credential()) origin = 'http://127.0.0.1:4720';
  }
  return origin;
}

function credential() {
  if (process.env.CHRONOS_SERVICE_KEY) return process.env.CHRONOS_SERVICE_KEY;
  const file = process.env.CHRONOS_KEY_FILE || path.join(os.homedir(), '.config', 'atlas', 'chronos.key');
  try { return fs.readFileSync(file, 'utf8').trim(); }
  catch (err) { if (err.code === 'ENOENT') return ''; throw err; }
}
export function authorized(header) {
  const key = credential();
  return enabled() && Boolean(key) && timingSafeEqual(Buffer.from(digest(header || '')), Buffer.from(digest('Bearer ' + key)));
}

async function call(route, { method = 'GET', body, trusted = false } = {}) {
  if (!origin) throw failure(503, 'Chronos is disabled');
  const headers = {};
  if (trusted) {
    const key = credential();
    if (!key) throw failure(503, 'Chronos service key unavailable');
    headers.Authorization = 'Bearer ' + key;
  }
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(origin + route, { headers, method, body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(120000) });
  const data = await res.json();
  if (!res.ok && !(res.status === 409 && data.conflict?.id)) throw failure(res.status, data.error || ('Chronos returned ' + res.status));
  return data;
}
export async function events({ from, to, query, max, availability }) {
  return (await call('/api/events?' + new URLSearchParams({ from, to, ...(availability && {availability:'1'}), ...(query && { query }), ...(max && { max }) }))).events;
}
export const entries = async () => (await call('/api/entries')).entries;
export const conflicts = async () => (await call('/api/conflicts', { trusted: true })).conflicts;
export const mutate = body => call('/api/mutate', { method: 'POST', body, trusted: true });
export const refresh = () => call('/api/refresh', { method: 'POST', trusted: true });

export function request(context, mutation) {
  const source = context?.source || 'Hestia';
  // Object key order can differ between providers and tool retries.
  const keys = [...new Set(Object.keys(mutation).concat(Object.keys(mutation.changes || {})))].sort();
  const requestId = digest((context?.scope || randomUUID()) + '\n' + JSON.stringify(mutation, keys));
  return { ...mutation, requestId, origin: source };
}

// Filing jobs own the vault lock. Persist their intents before acknowledging the
// tool and submit from the poller, which does not hold a lock across the callback.
const queue = path.join(DATA_DIR, 'chronos-outbox');
export function enqueue(body) {
  fs.mkdirSync(queue, { recursive: true });
  const file = path.join(queue, body.requestId + '.json');
  const tmp = file + '.' + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return { queued: true, requestId: body.requestId, note: 'Queued in Hestia for Chronos. Google sync is unconfirmed.' };
}
const queued = () => fs.existsSync(queue) ? fs.readdirSync(queue).filter(n => n.endsWith('.json')) : [];
export const hasQueued = () => queued().length > 0;
let draining;
export function drain(onRejected) {
  return draining ??= Promise.resolve().then(() => drainQueued(onRejected)).finally(() => { draining = undefined; });
}
async function drainQueued(onRejected) {
  for (const name of queued().sort((a,b) =>
    fs.statSync(path.join(queue,a)).mtimeMs - fs.statSync(path.join(queue,b)).mtimeMs)) {
    const file = path.join(queue, name);
    const body = JSON.parse(fs.readFileSync(file, 'utf8'));
    try {
      await mutate(body);
      fs.unlinkSync(file); // Chronos now owns the work, including a queued sync or durable conflict.
    } catch (err) {
      if (onRejected && [400, 404].includes(err.status)) {
        await onRejected(body, err.message);
        fs.unlinkSync(file);
      } else log('Chronos filing will retry: ' + err.message);
    }
  }
}
export const filingPrompt = 'Calendar.md is managed by Chronos. For confirmed calendar rows and dates fixed in mail, read calendar_entries first, match existing entries and use calendar_file for additions, changes or deletions. Skip requests already filed. Use the original mail/message id as source. Never edit Calendar.md directly. Chronos coordinates private and Athena events. Upcoming confirmed and tentative events publish to Google. Never file chases or waits as events. Report queued work accurately.';

export const assignBatch=body=>call('/api/assign',{method:'POST',body,trusted:true});
export async function assignmentReview() {
  const [rows,lookups]=await Promise.all([entries(),call('/api/lookups')]);
  const source=lookups.athena;
  const targets=(source?.enabled && !source.error ? source.nodes : []).filter(n=>!n.archived && ['cause','area','project'].includes(n.type))
    .map(({id,title,type,workflow,parentId})=>({id,title,type,workflow,parentId,parent:source.nodes.find(n=>n.id===parentId)?.title}));
  return {targets,rows:rows.filter(r=>r.reviewKey).map(({reviewKey,reviewRevision,title,start,when,suggestion,location,project})=>
    ({id:reviewKey,reviewRevision,title,start:start || when,suggestion,location,project}))};
}
