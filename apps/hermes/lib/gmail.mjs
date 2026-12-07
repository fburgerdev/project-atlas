// Gmail through its API, with the Google sign-in Atlas handed to this device.
// Only what Hermes needs: unread inbox mail, one message, its thread's labels and what
// Florian last wrote in it, the mail he sent, mark read, move to the bin.

import { accessToken } from './atlas-connect.mjs';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
let tokenFn = () => accessToken('google');
export const setTokenFn = (fn) => { tokenFn = fn; };

export async function api(url, { method = 'GET', body } = {}) {
  const token = await tokenFn();
  const res = await fetch(url.startsWith('http') ? url : GMAIL + url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Gmail ${res.status}: ${detail.slice(0, 200)}`);
  }
  return res.status === 204 ? {} : res.json();
}

const fromB64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function walk(part, fn) {
  if (!part) return;
  fn(part);
  for (const child of part.parts || []) walk(child, fn);
}

export function bodyText(payload) {
  let plain = '', html = '';
  walk(payload, (p) => {
    if (!p.body?.data) return;
    if (p.mimeType === 'text/plain' && !plain) plain = fromB64url(p.body.data);
    if (p.mimeType === 'text/html' && !html) html = fromB64url(p.body.data);
  });
  if (plain.trim()) return plain;
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>|<\/h\d>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

// Unread mail in the inbox from the last `days` days, newest first.
export async function unreadIds({ days = 30, max = 300 } = {}) {
  const ids = [];
  let pageToken = '';
  do {
    const q = new URLSearchParams({ q: `in:inbox is:unread newer_than:${days}d`, maxResults: '100', ...(pageToken ? { pageToken } : {}) });
    const list = await api(`/messages?${q}`);
    for (const m of list.messages || []) ids.push(m.id);
    pageToken = list.nextPageToken || '';
  } while (pageToken && ids.length < max);
  return { ids: ids.slice(0, max), complete: !pageToken };
}

export async function getMessage(id) {
  const m = await api(`/messages/${encodeURIComponent(id)}?format=full`);
  const headers = m.payload?.headers || [];
  const header = (n) => headers.find((h) => h.name.toLowerCase() === n.toLowerCase())?.value || '';
  let hasCalendar = false;
  const files = [];
  walk(m.payload, (p) => {
    if (p.mimeType === 'text/calendar' || /\.ics$/i.test(p.filename || '')) hasCalendar = true;
    if (p.filename && !/^image\//.test(p.mimeType || '')) files.push(p.filename);
  });
  return {
    id: m.id,
    threadId: m.threadId,
    labels: m.labelIds || [],
    headers,
    from: header('From'),
    to: header('To'),
    subject: header('Subject'),
    date: Number(m.internalDate) || Date.now(),
    snippet: m.snippet || '',
    text: bodyText(m.payload),
    hasCalendar,
    files,
  };
}

// Whether Florian wrote in this conversation before this message.
export async function threadHasSent(threadId, beforeId) {
  const t = await api(`/threads/${encodeURIComponent(threadId)}?format=minimal`);
  for (const m of t.messages || []) {
    if (m.id === beforeId) break;
    if ((m.labelIds || []).includes('SENT')) return true;
  }
  return false;
}

// The conversation before this message, for the AI: whether Florian wrote in it, and the
// text of what he last wrote (without what he quoted).
export async function threadContext(threadId, beforeId) {
  const t = await api(`/threads/${encodeURIComponent(threadId)}?format=full`);
  let last = null;
  for (const m of t.messages || []) {
    if (m.id === beforeId) break;
    if ((m.labelIds || []).includes('SENT')) last = m;
  }
  return { wroteBefore: Boolean(last), lastSent: last ? stripQuoted(bodyText(last.payload)).slice(0, 2000) : '' };
}

// A message's own text, without the quoted conversation below it.
export function stripQuoted(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^\s*(On .{4,200} wrote:|Am .{4,200} schrieb.{0,200}|-{2,}\s*(Original Message|Ursprüngliche Nachricht)\s*-{2,}|Von:\s.+|From:\s.+@.+)\s*$/i.test(line)) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

// Mail Florian sent after a moment (seconds), oldest first.
export async function sentIds({ afterSec, max = 50 }) {
  const q = new URLSearchParams({ q: `in:sent after:${Math.floor(afterSec)}`, maxResults: String(max) });
  const list = await api(`/messages?${q}`);
  return (list.messages || []).map((m) => m.id).reverse();
}

export const markRead =(id) => api(`/messages/${encodeURIComponent(id)}/modify`, { method: 'POST', body: { removeLabelIds: ['UNREAD'] } });
export const trash = (id) => api(`/messages/${encodeURIComponent(id)}/trash`, { method: 'POST' });

export async function spamCount() {
  const r = await api(`/messages?${new URLSearchParams({ q: 'in:spam newer_than:7d', maxResults: '100' })}`);
  return (r.messages || []).length;
}
