// Mail through Hermes, the Atlas app that holds the Gmail connection (apps/hermes,
// docs/hestia-via-hermes.md there). With `"mail": "hermes"` in config.json, google.js
// asks here instead of Gmail for everything it reads: the brain update's mail, search,
// threads and attachments. Drafts, Send, archiving and the calendar still go to Google
// directly. Hermes down is an error the caller reports ("Hermes not reachable"); there
// is no silent fallback to Gmail.
//
// Where: config.hermes.url, else HERMES_URL, else http://127.0.0.1:4950 (Atlas starts
// Hermes there on the same machine). A key, if Hermes wants one: config.hermes.key or
// HERMES_KEY, sent as x-hermes-key.

let cfg = {};
let fetchFn = (...a) => globalThis.fetch(...a);

export function initHermes(config = {}, override = {}) {
  cfg = config || {};
  if (override.fetch) fetchFn = override.fetch;
}

export const mailViaHermes = () => String(cfg.mail || '').toLowerCase() === 'hermes';
export const hermesUrl = () => String(cfg.hermes?.url || process.env.HERMES_URL || 'http://127.0.0.1:4950').replace(/\/+$/, '');

async function get(route, timeoutMs = 60_000) {
  const key = cfg.hermes?.key || process.env.HERMES_KEY || '';
  let res;
  try {
    res = await fetchFn(`${hermesUrl()}${route}`, { headers: key ? { 'x-hermes-key': key } : {}, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new Error(`Hermes not reachable at ${hermesUrl()} (${err.name === 'TimeoutError' ? 'no answer in time' : err.message}). Atlas runs it; see whether Hermes is up in Atlas.`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Hermes answered ${res.status}: ${data.error || 'no detail'}`), { status: res.status, route });
  return data;
}

// The same shapes google.js returns from Gmail.
export async function since(sinceMs) {
  const r = await get(`/api/mail/since?t=${Math.floor(sinceMs)}`, 30 * 60_000);
  return Object.assign(r.threads || [], { read: r.read, skipped: r.skipped });
}

export const search = ({ query, max = 10 }) => get(`/api/mail/search?${new URLSearchParams({ q: query, max: String(max) })}`);

export const readThread = ({ threadId }) => get(`/api/mail/thread/${encodeURIComponent(threadId)}`);

// The mails Hermes marked "reply needed" that Hestia has not taken yet (handoff.js).
export const handoff = () => get('/api/mail/handoff');
export const inboxChanges = since => get('/api/mail/changes?since=' + since);
export const itemText = id => get('/api/text/' + encodeURIComponent(id));
export async function outlookMessage(item, messageId) {
  const { conversationId, mailbox, account } = item;
  if (!messageId || !conversationId || !mailbox) throw new Error('Outlook message identity is incomplete');
  const query = new URLSearchParams({ provider: 'outlook', conversationId, messageId, mailbox });
  if (account) query.set('account', account);
  const m = await get('/api/mail/evidence?' + query);
  if (m.provider !== 'outlook' || m.mailbox !== mailbox || m.conversationId !== conversationId || m.messageId !== messageId
    || (m.account && account && m.account !== account) || typeof m.text !== 'string' || (!m.text.trim() && !m.attachments?.length)) {
    throw new Error('Hermes returned incomplete or mismatched Outlook evidence');
  }
  return m;
}

async function post(route, body) {
  const key = cfg.hermes?.key || process.env.HERMES_KEY || '';
  const res = await fetchFn(`${hermesUrl()}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { 'x-hermes-key': key } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Hermes answered ${res.status}`);
}

export const handoffTaken = (id, thread = '') => post(`/api/mail/handoff/${encodeURIComponent(id)}/taken`, { thread });

// WhatsApp since a moment, for the brain update: { chats: [{ chat, name, group, messages:
// [{ date, from, sent, text }] }], linked }. One-to-one chats in full, groups where it mattered.
export const whatsappSince = (sinceMs) => get(`/api/mail/whatsapp/since?t=${Math.floor(sinceMs)}`);

// Waiting For events Hermes found (waitingfor.js): rows a message answered, rows to add.
export const waiting = () => get('/api/mail/waiting');
export const waitingDone = (id, result) => post(`/api/mail/waiting/${encodeURIComponent(id)}/done`, { result });

export async function attachment({ messageId, part }) {
  const r = await get(`/api/mail/attachment/${encodeURIComponent(messageId)}/${encodeURIComponent(part)}`, 5 * 60_000);
  return { ...r, data: Buffer.from(r.data || '', 'base64') };
}
