// Hestia's Gmail capability is used only on the local Hermes connection.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let cfg = {};
let fetchFn = (...args) => globalThis.fetch(...args);

export function initHermes(config = {}, override = {}) {
  cfg = config || {};
  fetchFn = override.fetch || ((...args) => globalThis.fetch(...args));
}

export const mailViaHermes = () => String(cfg.mail || '').toLowerCase() === 'hermes';
export const otherFeedsEnabled = () => mailViaHermes() || cfg.resumeHermesFeed === true;
export const hermesUrl = () => cfg.hermes?.url || process.env.HERMES_URL || 'http://127.0.0.1:4950';
const atlasUrl = () => process.env.ATLAS_URL || cfg.atlas?.url || cfg.atlasUrl || cfg.vault?.atlasUrl || 'http://127.0.0.1:4700';

function localOrigin(base) {
  let url;
  try { url = new URL(base); } catch { /* report a credential-free error */ }
  if (!url || !['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('A local service URL is required');
  return url.origin;
}

export function manageAccessUrl() {
  try { return localOrigin(atlasUrl()) + '/#connections/gmail?app=hestia'; } catch { return ''; }
}

export async function gmailAccount() {
  const origin = localOrigin(atlasUrl());
  let data;
  try {
    const res = await fetchFn(origin + '/api/gmail-access', { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (res.ok) data = await res.json();
  } catch { /* keep diagnostics free of credentials */ }
  const account = data?.accounts?.length === 1 && data.accounts[0];
  const grants = Array.isArray(account?.grants) ? account.grants : [];
  if (!/^[\w-]{1,256}$/.test(account?.account || '') || ![['hermes', 'inbox-sync'], ['hestia', 'read']].every(([app, action]) =>
    grants.some(grant => grant?.app === app && grant.action === action && grant.allowed === true))) {
    throw new Error('Atlas Gmail read access is unavailable');
  }
  return account.account;
}

async function registeredHermes() {
  const atlas = localOrigin(atlasUrl());
  const response = await fetchFn(atlas + '/api/discovery/hermes', {
    redirect: 'error', signal: AbortSignal.timeout(3000),
  }).catch(() => null);
  const entry = response?.ok && await response.json().catch(() => null);
  if (entry?.name !== 'hermes' || entry.cached !== false) throw Error('Atlas cannot confirm the Hermes route');
  const origin = localOrigin(entry.url);
  // Never send a machine-local key to a new origin selected by discovery.
  if ((cfg.hermes?.url || process.env.HERMES_URL || cfg.hermes?.key || process.env.HERMES_KEY) &&
      origin !== localOrigin(hermesUrl())) throw Error('Atlas and Hestia disagree on the Hermes route');
  return origin;
}

async function request(route, { timeoutMs = 60_000, account, gmail = false, mixed = false, body } = {}) {
  const resume = cfg.resumeHermesFeed && !mailViaHermes() && !gmail && account === undefined;
  const origin = resume ? await registeredHermes() : localOrigin(hermesUrl());
  const headers = {};
  if (gmail || account !== undefined) {
    const current = await gmailAccount();
    if (account !== undefined && account !== current) throw new Error('Atlas Gmail account changed or is unavailable');
    account = current;
    const dir = process.env.ATLAS_GMAIL_ACCESS_DIR || path.join(os.homedir(), '.config', 'atlas', 'gmail-access');
    let key;
    try { key = (await fs.readFile(path.join(dir, 'hestia.key'), 'utf8')).trim(); } catch { /* unavailable */ }
    if (!key || !/^[a-zA-Z0-9_-]+$/.test(key)) throw new Error('Hestia Gmail service key unavailable');
    headers.Authorization = 'Bearer ' + key;
    headers['X-Atlas-Account'] = account;
  }
  const key = cfg.hermes?.key || process.env.HERMES_KEY;
  if (key) headers['x-hermes-key'] = key;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  async function send(endpoint, options = {}) {
    let res;
    try {
      res = await fetchFn(origin + endpoint, { headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs), ...options });
    } catch { throw new Error('Hermes not reachable'); }
    if (!res.ok) throw Object.assign(new Error('Hermes answered ' + res.status), { status: res.status });
    return res;
  }
  // Old Hermes ignores the delegate headers. Confirm it runs the scoped feed
  // before requesting Gmail or acknowledging work. This probe reads no inbox entries.
  if (account && !mixed) {
    const end = Number.MAX_SAFE_INTEGER;
    const probe = await send('/api/mail/changes?since=' + end + '&gmailSince=' + end);
    const batch = await probe.json().catch(() => null);
    if (!batch?.gmailRead?.allowed || batch.gmailRead.account !== account) throw new Error('Hermes did not confirm the Gmail account');
  }
  const res = await send(route, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
  if (mixed && account && res.headers.get('X-Atlas-Gmail-Read') !== 'allowed') throw new Error('Hermes withheld Gmail');
  if (body === undefined || route === '/api/mail/contact-review') {
    try { return await res.json(); } catch { throw new Error('Invalid Hermes response'); }
  }
}

const get = (route, timeoutMs) => request(route, { timeoutMs });
const gmailGet = (route, account, timeoutMs) => request(route, { gmail: true, account, timeoutMs });

export async function sync() {
  const base = cfg.resumeHermesFeed && !mailViaHermes() ? await registeredHermes() : localOrigin(hermesUrl());
  const response = await fetchFn(base + '/api/sync', {
    method:'POST', headers:{ 'Content-Type':'application/json', 'X-Hermes-UI':'1' },
    body:'{}', redirect:'error', signal:AbortSignal.timeout(150000),
  });
  if (!response.ok) throw Error('Hermes could not sync (' + response.status + ').');
  const result = await response.json();
  if (!result.ok) throw Error('Hermes did not confirm the sync.');
  return result;
}

// The same shapes google.js returns from Gmail.
export async function since(sinceMs, account) {
  const r = await gmailGet(`/api/mail/since?t=${Math.floor(sinceMs)}`, account, 30 * 60_000);
  if (!Array.isArray(r?.threads)) throw Error('Invalid Hermes mail history');
  return Object.assign(r.threads, { read: r.read, skipped: r.skipped });
}

export const search = ({ query, max = 10, account }) => gmailGet(`/api/mail/search?${new URLSearchParams({ q: query, max: String(max) })}`, account);

export const readThread = ({ threadId, account }) => gmailGet(`/api/mail/thread/${encodeURIComponent(threadId)}`, account);

// The mails Hermes marked "reply needed" that Hestia has not taken yet (handoff.js).
// A managed poll reads Gmail under one account and the other providers independently.
function feed(route, scope) {
  if (!scope) {
    if (mailViaHermes()) throw new Error('A managed feed scope is required');
    return get(route);
  }
  return request(route, { ...scope, mixed: true });
}
export const handoff = scope => feed('/api/mail/handoff', scope);
export async function inboxChanges(since, scope) {
  const batch = await feed('/api/mail/changes?since=' + since + (scope ? '&gmailSince=' + since : ''), scope);
  if (!scope?.account) return batch;
  if (batch.gmailRead?.allowed !== true || batch.gmailRead.account !== scope.account) throw new Error('Hermes withheld Gmail');
  return { ...batch, fetchedAt: batch.gmailFetchedAt };
}
export const itemText = id => get('/api/text/' + encodeURIComponent(id) + '?reply=1');
export async function outlookMessage(item, messageId) {
  const { conversationId, mailbox, account } = item;
  if (!messageId || !conversationId || !mailbox) throw new Error('Outlook message identity is incomplete');
  const query = new URLSearchParams({ provider: 'outlook', conversationId, messageId, mailbox });
  const m = await get('/api/mail/evidence?' + query);
  if (m.provider !== 'outlook' || m.mailbox !== mailbox || m.conversationId !== conversationId || m.messageId !== messageId
    || (m.account && account && m.account !== account) || typeof m.text !== 'string' || (!m.text.trim() && !m.attachments?.length)) {
    throw new Error('Hermes returned incomplete or mismatched Outlook evidence');
  }
  return m;
}

const post = (route, body, account) => request(route, { body, account, timeoutMs: 30_000 });

export const handoffTaken = (id, thread = '') => post(`/api/mail/handoff/${encodeURIComponent(id)}/taken`, { thread });

// WhatsApp since a moment, for the brain update: { chats: [{ chat, name, group, messages:
// [{ date, from, sent, text }] }], linked }. One-to-one chats in full, groups where it mattered.
export const whatsappSince = (sinceMs) => get(`/api/mail/whatsapp/since?t=${Math.floor(sinceMs)}`);

// Waiting For events Hermes found (waitingfor.js): rows a message answered, rows to add.
export const waiting = scope => feed('/api/mail/waiting', scope);
export const waitingDone = (id, result, account) => post(`/api/mail/waiting/${encodeURIComponent(id)}/done`, { result }, account);

export async function attachment({ messageId, part, account }) {
  const r = await gmailGet(`/api/mail/attachment/${encodeURIComponent(messageId)}/${encodeURIComponent(part)}`, account, 5 * 60_000);
  return { ...r, data: Buffer.from(r.data || '', 'base64') };
}

export const contactReview=(body,account)=>request('/api/mail/contact-review',{gmail:true,body,account});

// Never use Athena's feed grant to present correspondence in a conversation.
export async function professionalDigest(nodes) {
  const account=await gmailAccount().catch(()=>null);
  const end=Number.MAX_SAFE_INTEGER;
  const route='/api/mail/changes?since='+end+'&gmailSince='+end+'&digest=1';
  const batch=await request(route,account ? {account,mixed:true} : {});
  if(!Array.isArray(batch.digest)) throw Error('Hermes digest unavailable');
  const gmailAvailable=Boolean(account && batch.gmailRead?.allowed && batch.gmailRead.account===account &&
    await gmailAccount().catch(()=>null)===account);
  const tasks=new Map(nodes.filter(n=>n.type==='next-action' && n.details?.mailRequest).map(n=>[n.details.mailRequest,n]));
  const entries=batch.digest.flatMap(row=>{
    if(row.provider==='gmail' && (!gmailAvailable || row.account!==account)) return [];
    if(!row.identity || !['gmail','outlook','whatsapp'].includes(row.provider)) return [];
    const {provider,from,subject,summary,date}=row;
    const task=tasks.get(row.identity);
    const resolved=nodes.filter(n=>n.type==='waiting-for' && n.state==='resolved' &&
      n.details?.mailDelivery===row.identity).map(n=>n.title);
    return [{provider,from,subject,summary,date,resolved,...(task && {task:{title:task.title,state:task.state,due:task.details.due}})}];
  });
  return {gmailAvailable,entries};
}
