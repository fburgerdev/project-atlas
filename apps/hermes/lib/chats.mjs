// WhatsApp messages, kept in full (Florian, 07-12-2026: fetched full, not 300 characters, and
// into the data repo too), in their own file `messages.json`, next to `items.json`: WhatsApp
// cannot be fetched again later, and a separate file means that if Atlas's guard ever keeps
// one message's file out of git, the sorted items still go in.
//
// An item in the view is a burst of one chat: messages that come in while the item is still
// open join it, and it is sorted again; once acknowledged, the next message starts a new
// item. Florian's own messages are kept too (for Hestia's brain update and for Waiting For),
// never shown as items; one he writes in a chat closes the chat's open item (answered on the
// phone).

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const KEEP_DAYS = 30;
const SETTLE_ONE_MS = 30_000; // a one-to-one chat is sorted once it has been quiet this long
const SETTLE_GROUP_MS = 3 * 60_000; // a group waits longer, so a burst costs one call
const ASK_SETTLE_MS = 2 * 60_000; // his own messages, before asking whether they ask for something

export function openChats(dir) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'messages.json');
  let data = { messages: {}, names: {}, pendingAsks: [] };
  try { data = { ...data, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch {}
  return {
    data,
    save() {
      const tmp = file + '.tmp';
      writeFileSync(tmp, JSON.stringify(data, null, 1));
      renameSync(tmp, file);
    },
  };
}

const nameOfChat = (chats, rec) => rec.chatName || chats.data.names[rec.chat] || rec.chat.split('@')[0];

export function exactMessage(chats, chat, id) {
  const rec = chats.data.messages[id];
  if (!chat || !id || rec?.chat !== chat || rec.fromMe || rec.id !== id) return null;
  return { messageId: rec.id, conversationId: rec.chat, from: rec.from, date: rec.date, text: rec.text };
}

// One message in. Returns what happened: 'dup', 'own', 'joined' or 'new'.
export function addMessage(store, chats, rec, now = Date.now()) {
  if (!rec?.id || chats.data.messages[rec.id]) return 'dup';
  if (!rec.fromMe && !rec.group && rec.from) chats.data.names[rec.chat] = rec.from;
  if (rec.group && rec.chatName) chats.data.names[rec.chat] = rec.chatName;
  chats.data.messages[rec.id] = rec;
  const items = store.data.items;
  const open = Object.values(items).find((i) => i.source === 'whatsapp' && i.chat === rec.chat && i.state === 'new');
  if (rec.fromMe) {
    chats.data.pendingAsks.push(rec.id);
    // He answered on the phone: the chat's open item is done, and Hestia need not draft.
    if (open && !rec.group && rec.date > open.date) { open.state = 'answered'; open.doneAt = now; open.replyNeeded = false; }
    chats.save(); store.save();
    return 'own';
  }
  if (open) {
    (open.messages ||= []).push(rec.id); // items from before 07-12-2026 have no list
    open.date = Math.max(open.date, rec.date);
    open.unsorted = true;
    open.mentionsMe = open.mentionsMe || Boolean(rec.mentionsMe);
    if (!open.sortedBy || open.sortedBy === 'rules') open.summary = rec.text.slice(0, 140);
    chats.save(); store.save();
    return 'joined';
  }
  items[`wa:${rec.id}`] = {
    id: `wa:${rec.id}`,
    source: 'whatsapp',
    chat: rec.chat,
    group: Boolean(rec.group),
    messages: [rec.id],
    fromName: rec.group ? nameOfChat(chats, rec) : rec.from,
    fromEmail: '',
    subject: rec.group ? `${nameOfChat(chats, rec)}` : 'WhatsApp',
    date: rec.date,
    category: rec.group ? 'group' : 'whatsapp',
    project: '',
    knownAs: [],
    important: false,
    replyNeeded: false,
    mentionsMe: Boolean(rec.mentionsMe),
    summary: rec.text.slice(0, 140),
    reason: '',
    deadline: '',
    files: [],
    sortedBy: 'rules',
    unsorted: true,
    state: 'new',
    seenAt: now,
  };
  // Greyed until sorted if it is a group that does not mention him; sorting sets it with isGrey.
  items[`wa:${rec.id}`].grey = Boolean(rec.group) && !rec.mentionsMe;
  chats.save(); store.save();
  return 'new';
}

const fmt = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}. ${p(d.getHours())}:${p(d.getMinutes())}`;
};

// The chat as text, for the AI and the view: the last `limit` messages up to the item's last
// one, his own marked "Florian", the item's new ones marked "(new)".
export function conversationText(chats, chat, { mark = [], limit = 30, until = Infinity } = {}) {
  const isNew = new Set(mark);
  return Object.values(chats.data.messages)
    .filter((m) => m.chat === chat && m.date <= until)
    .sort((a, b) => a.date - b.date)
    .slice(-limit)
    .map((m) => `${fmt(m.date)} ${m.fromMe ? 'Florian' : m.from}${isNew.has(m.id) ? ' (new)' : ''}: ${m.text}`)
    .join('\n');
}

// The open items whose burst has settled and needs sorting.
export function dueForSorting(store, now = Date.now()) {
  return Object.values(store.data.items).filter((i) => i.source === 'whatsapp' && i.unsorted && i.state === 'new'
    && now - i.date >= (i.group && !i.mentionsMe ? SETTLE_GROUP_MS : SETTLE_ONE_MS));
}

// His own messages that have settled, by chat: [{ chat, ids }].
export function dueAsks(chats, now = Date.now()) {
  const byChat = new Map();
  const stillWriting = new Set(); // a chat where he is still writing waits for the next round
  for (const id of chats.data.pendingAsks) {
    const m = chats.data.messages[id];
    if (!m) continue;
    if (now - m.date < ASK_SETTLE_MS) stillWriting.add(m.chat);
    if (!byChat.has(m.chat)) byChat.set(m.chat, []);
    byChat.get(m.chat).push(id);
  }
  return [...byChat].filter(([chat]) => !stillWriting.has(chat)).map(([chat, ids]) => ({ chat, ids }));
}

export function doneAsks(chats, ids) {
  const done = new Set(ids);
  chats.data.pendingAsks = chats.data.pendingAsks.filter((id) => !done.has(id));
  chats.save();
}

// For Hestia's brain update: what came in and went out on WhatsApp since `t`. One-to-one
// chats in full; a group only where he wrote, or a burst Hermes found important, mentioning
// him or needing him.
export function since(store, chats, t) {
  const worth = new Set();
  for (const i of Object.values(store.data.items)) {
    if (i.source === 'whatsapp' && i.group && (i.important || i.replyNeeded || i.mentionsMe)) for (const id of i.messages || []) worth.add(id);
  }
  const byChat = new Map();
  for (const m of Object.values(chats.data.messages)) {
    if (m.date <= t) continue;
    if (m.group && !m.fromMe && !worth.has(m.id)) continue;
    if (!byChat.has(m.chat)) byChat.set(m.chat, []);
    byChat.get(m.chat).push(m);
  }
  return [...byChat].map(([chat, list]) => ({
    chat,
    name: nameOfChat(chats, list.find((m) => m.chatName) || list[0]),
    group: Boolean(list[0].group),
    messages: list.sort((a, b) => a.date - b.date).map((m) => ({ date: new Date(m.date).toISOString(), from: m.fromMe ? 'Florian' : m.from, sent: Boolean(m.fromMe), text: m.text })),
  })).sort((a, b) => a.messages[0].date.localeCompare(b.messages[0].date));
}

// Forget messages older than KEEP_DAYS.
export function prune(chats, now = Date.now()) {
  let n = 0;
  for (const [id, m] of Object.entries(chats.data.messages)) {
    if (now - m.date > KEEP_DAYS * 864e5) { delete chats.data.messages[id]; n++; }
  }
  if (n) { chats.data.pendingAsks = chats.data.pendingAsks.filter((id) => chats.data.messages[id]); chats.save(); }
  return n;
}
