// Mail for the other Atlas apps: what Hestia used to read from Gmail itself (docs/hestia-via-hermes.md).
// Fetched live from Gmail on each ask and never stored, so no mail text reaches Hermes's data
// folder (and with it the data repo). The shapes are the ones Hestia's google.js returned, so
// Hestia's callers and the agent's tools see no difference.

import { api as gmailApi } from './gmail.mjs';

let api = gmailApi;
export const setApi = (fn) => { api = fn; }; // tests

const fromB64url = (s) => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const header = (m, name) => (m.payload?.headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';

function walk(part, fn) {
  if (!part) return;
  fn(part);
  for (const child of part.parts || []) walk(child, fn);
}

function bodyText(payload) {
  let plain = '', html = '';
  function visit(p) {
    if (!p || p.filename || p.mimeType === 'message/rfc822') return;
    for (const child of p.parts || []) visit(child);
    if (!p.body?.data) return;
    if (p.mimeType === 'text/plain' && !plain) plain = fromB64url(p.body.data).toString('utf8');
    if (p.mimeType === 'text/html' && !html) html = fromB64url(p.body.data).toString('utf8');
  }
  visit(payload);
  if (plain) return plain;
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const cut = (text, limit) => (text.length > limit ? `${text.slice(0, limit)}\n[cut: the message is longer]` : text);

// The files a message carries, by part id (stable for a message; Gmail's attachment ids are not).
export function attachmentsOf(payload) {
  const out = [];
  walk(payload, (part) => {
    if (!part.filename || !(part.body?.attachmentId || part.body?.data)) return;
    const disposition = (part.headers || []).find((h) => h.name.toLowerCase() === 'content-disposition')?.value || '';
    out.push({
      part: String(part.partId ?? ''),
      name: part.filename,
      type: part.mimeType || 'application/octet-stream',
      size: part.body.size || 0,
      ...(/^\s*inline/i.test(disposition) ? { inline: true } : {}),
    });
  });
  return out;
}

// Automated mail: no person wrote it and nobody answers it. Judged from the headers alone.
const AUTOMATED_FROM = /(^|[<\s"])(no-?reply|do-?not-?reply|donotreply|notifications?|notify|mailer-daemon|postmaster|bounces?)[^@\s]*@/i;
export function isAutomated(headers, labels = []) {
  if (labels.includes('SENT')) return false;
  const get = (name) => headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
  if (AUTOMATED_FROM.test(get('From'))) return true;
  const auto = get('Auto-Submitted');
  if (auto && !/^no$/i.test(auto.trim())) return true;
  if (/^(bulk|list|junk)$/i.test(get('Precedence').trim())) return true;
  if (get('List-Unsubscribe') && (get('List-Id') || /^(bulk|list)$/i.test(get('Precedence').trim()) || get('Feedback-ID'))) return true;
  return false;
}

export async function search({ query, max = 10 }) {
  const n = Math.min(Math.max(Number(max) || 10, 1), 25);
  const list = await api(`/messages?${new URLSearchParams({ q: query, maxResults: String(n) })}`);
  const out = [];
  for (const { id } of list.messages || []) {
    const m = await api(`/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`);
    out.push({
      threadId: m.threadId,
      date: header(m, 'Date'),
      from: header(m, 'From'),
      to: header(m, 'To'),
      subject: header(m, 'Subject'),
      snippet: m.snippet || '',
      labels: (m.labelIds || []).filter((l) => ['SENT', 'INBOX', 'DRAFT', 'UNREAD'].includes(l)),
    });
  }
  return out;
}

export async function readThread({ threadId }) {
  const thread = await api(`/threads/${encodeURIComponent(threadId)}?format=full`);
  return (thread.messages || []).map((m) => {
    const files = attachmentsOf(m.payload);
    return {
      messageId: m.id,
      date: header(m, 'Date'),
      from: header(m, 'From'),
      to: header(m, 'To'),
      cc: header(m, 'Cc') || undefined,
      subject: header(m, 'Subject'),
      labels: (m.labelIds || []).filter((l) => ['SENT', 'INBOX', 'DRAFT'].includes(l)),
      text: cut(bodyText(m.payload), 20_000),
      ...(files.length ? { attachments: files } : {}),
    };
  });
}

// A feed reader needs the complete body of precisely this message, even after
// the conversation receives further replies. Attachment bytes stay in Gmail.
export async function readMessage(messageId) {
  const m = await api('/messages/' + encodeURIComponent(messageId) + '?format=full');
  return {
    messageId: m.id, conversationId: m.threadId, from: header(m, 'From'), to: header(m, 'To'),
    date: header(m, 'Date'), subject: header(m, 'Subject'), text: bodyText(m.payload),
    attachments: attachmentsOf(m.payload),
  };
}

// One attachment, whole, its bytes as base64 (JSON carries no Buffer).
export async function attachment({ messageId, part }) {
  const m = await api(`/messages/${encodeURIComponent(messageId)}?format=full`);
  let found = null;
  walk(m.payload, (p) => { if (!found && p.filename && String(p.partId) === String(part)) found = p; });
  if (!found) throw Object.assign(new Error(`The mail ${messageId} has no attachment in part "${part}". Read its thread again for the list of its attachments.`), { status: 404 });
  let b64 = found.body?.data;
  if (!b64) {
    if (!found.body?.attachmentId) throw new Error(`The attachment "${found.filename}" is empty.`);
    b64 = (await api(`/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(found.body.attachmentId)}`)).data;
  }
  return {
    name: found.filename,
    type: found.mimeType || 'application/octet-stream',
    data: fromB64url(b64).toString('base64'),
    mail: { threadId: m.threadId, subject: header(m, 'Subject'), from: header(m, 'From'), date: header(m, 'Date') },
  };
}

// All mail that arrived or went out after a moment, grouped by conversation, oldest first:
// what Hestia's brain update reads. Drafts, spam, trash, Promotions, Social and automated
// mail are left out. `read` and `skipped` say how much was read and left out.
export async function since(sinceMs) {
  const q = `after:${Math.floor(sinceMs / 1000)} -in:drafts -in:spam -in:trash -category:promotions -category:social`;
  const ids = [];
  let pageToken = '';
  do {
    const list = await api(`/messages?${new URLSearchParams({ q, maxResults: '500', ...(pageToken ? { pageToken } : {}) })}`);
    for (const m of list.messages || []) ids.push(m.id);
    pageToken = list.nextPageToken || '';
  } while (pageToken && ids.length < 5000);
  let skipped = 0;
  const kept = [];
  for (const id of ids.reverse()) {
    const meta = await api(`/messages/${id}?${new URLSearchParams([['format', 'metadata'], ...['From', 'Auto-Submitted', 'Precedence', 'List-Unsubscribe', 'List-Id', 'Feedback-ID'].map((h) => ['metadataHeaders', h])])}`);
    if (Number(meta.internalDate) <= sinceMs) continue;
    if (isAutomated(meta.payload?.headers || [], meta.labelIds || [])) { skipped += 1; continue; }
    kept.push(id);
  }
  const limit = kept.length > 150 ? 2500 : 8000;
  const threads = new Map();
  for (const id of kept) {
    const m = await api(`/messages/${id}?format=full`);
    const entry = threads.get(m.threadId) || { threadId: m.threadId, subject: header(m, 'Subject'), messages: [] };
    entry.messages.push({
      sent: (m.labelIds || []).includes('SENT'),
      date: header(m, 'Date'),
      from: header(m, 'From'),
      to: header(m, 'To'),
      cc: header(m, 'Cc') || '',
      text: cut(bodyText(m.payload), limit),
    });
    threads.set(m.threadId, entry);
  }
  return { threads: [...threads.values()], read: kept.length, skipped };
}
