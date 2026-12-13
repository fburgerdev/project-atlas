// One sync: read the unread inbox, sort what is new, notice what was read elsewhere, sort the
// WhatsApp bursts that have settled, and look at what Florian sent for things he now waits on.
// The store holds what Hermes drew from a mail (sender, subject, category, project, summary,
// why, state), never the mail's text and never a login code; WhatsApp texts are in chats.mjs.
//
// Waiting For (Florian, 07-12-2026: "auto update the brain for waiting for rows", both ways):
// a message that answers an open row, and a mail or message of his that asks for something,
// become events in `store.data.waiting`. Athena consumes outgoing requests here and checks
// incoming evidence through the inbox feed. Hermes never writes the brain.

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { inboxFeed } from './feed.mjs';
import { rulesFor, parseFrom, isGrey, replyContextFor, allowsReply } from './classify.mjs';
import { whoIs, whoIsNamed, notesAbout } from './brain.mjs';
import { burstText, conversationText, dueForSorting, dueAsks, doneAsks, whatsAppEchoId } from './chats.mjs';

const KEEP_DAYS = 30;
const CHASE_DAYS = 10; // Florian, 12-11-2026: ten days, not seven
const FIRST_SENT_LOOK_BACK_MS = 2 * 3600_000;

export function openStore(dir) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'items.json');
  let data = { items: {}, lastSync: 0, lastError: '', spam: 0, waiting: [], sentAfter: 0, sentSeen: {} };
  try { data = { ...data, ...JSON.parse(readFileSync(file, 'utf8')) }; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const journal = inboxFeed(dir, data);
  const store = {
    data,
    changesSince: journal.since,
    save() {
      const update = journal.prepare();
      const tmp = file + '.tmp';
      writeFileSync(tmp, JSON.stringify({ ...data, feed: update.feed }, null, 1));
      renameSync(tmp, file);
      journal.commit(update);
    },
  };
  if (!data.feed) store.save();
  return store;
}

const dmy = (ms) => {
  const d = new Date(ms);
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
};

const brainInput = (brain) => ({ projects: brain.projects || [], areas: brain.areas || [], goals: brain.goals || {}, waiting: brain.waiting || [] });

// The rows a message answers, as events, once each (a row already answered is not again).
function answered(store, brain, item, numbers, now) {
  const rows = (brain.waiting || []).filter((r) => numbers.includes(r.n));
  const out = [];
  for (const r of rows) {
    if ((store.data.waiting ||= []).some((e) => e.kind === 'answered' && e.account === item.account && e.line === r.line)) continue;
    store.data.waiting.push({
      id: `ans-${item.id}-${r.n}`.replace(/[^\w-]/g, '_'),
      kind: 'answered', state: 'open', at: now,
      section: r.section, person: r.person, waitingOn: r.waitingOn, line: r.line,
      provider: item.provider, account: item.account, source: item.source || 'mail', ref: item.id, from: item.fromName, date: item.date, summary: item.summary,
    });
    out.push({ person: r.person, waitingOn: r.waitingOn });
  }
  if (out.length) item.answers = [...(item.answers || []), ...out];
}

function asked(store, { ref, source, provider, account, date, out, now, echoIds }) {
  if (out?.asks !== true || replyContextFor(out) !== 'professional' || out.alreadyListed || !out.section || !out.person || !out.waitingOn) return false;
  const id = `ask-${ref}`.replace(/[^\w-]/g, '_');
  if ((store.data.waiting ||= []).some((e) => e.id === id)) return false;
  store.data.waiting.push({
    id, kind: 'asked', state: 'open', at: now,
    section: out.section, person: out.person, waitingOn: out.waitingOn, chaseBy: `${dmy(date + CHASE_DAYS * 864e5)}\\*`,
    source, provider, account, ref, date, replyContext: out.replyContext, ...(echoIds && { echoIds }),
  });
  return true;
}

const itemId = (account, id) => account ? 'gmail-' + account + '-' + id : id;

export async function classifyMail(store, m, { ai, ready, brain, ctx = {}, now = Date.now(), log = () => {} }) {
  const sender = parseFrom(m.from);
  const knownAs = whoIs(brain, sender.email);
  const rules = rulesFor({ headers: m.headers, subject: m.subject, text: m.text, hasCalendar: m.hasCalendar, threadHasSent: ctx.wroteBefore, knownSender: knownAs.length > 0 });
  const item = {
    ...m.scope,
    id: m.id,
    threadId: m.threadId,
    fromName: sender.name,
    fromEmail: sender.email,
    // A code in the subject is masked, so the store never holds it.
    subject: (rules.code ? String(m.subject || '').split(rules.code).join('••••') : m.subject) || '(no subject)',
    date: m.date,
    category: rules.category,
    project: '',
    knownAs,
    important: false,
    replyNeeded: false,
    summary: rules.category === 'code' ? '' : (m.snippet || '').slice(0, 140),
    reason: '',
    deadline: '',
    files: m.files || [],
    sortedBy: 'rules',
    state: 'new',
    seenAt: now,
  };
  // Every mail but a login code goes to the AI when it is there, newsletters too, so one
  // that matters is not greyed out unseen. The AI decides; the rules were only its hint.
  if (ai && rules.category !== 'code' && ready?.() === false) item.classificationPending = true;
  else if (ai && rules.category !== 'code') {
    try {
      const out = await ai({
        channel: 'mail', from: m.from, subject: m.subject, text: m.text, rules,
        notes: notesAbout(brain, knownAs), wroteBefore: ctx.wroteBefore, lastSent: ctx.lastSent,
        ...brainInput(brain),
      });
      if (out) {
        // A calendar file is a fact; everything else is the AI's call.
        if (!(rules.category === 'invite' && m.hasCalendar)) item.category = out.category;
        if (out.project && item.category !== 'newsletter') item.project = out.project;
        item.important = out.important;
        item.replyContext = replyContextFor(out);
        item.replyNeeded = item.replyContext === 'professional' && out.replyNeeded === true;
        item.summary = out.summary || item.summary;
        item.reason = out.reason || '';
        item.deadline = out.deadline || '';
        item.sortedBy = 'ai';
        if (out.answers?.length) answered(store, brain, item, out.answers, now);
      }
    } catch (e) {
      item.classificationPending = true;
      log('ai: ' + e.message);
    }
  }
  // Sorted by the rules alone (no AI, or it failed): a reply to him is never greyed away.
  if (item.sortedBy === 'rules' && rules.category === 'reply') item.important = true;
  item.grey = isGrey(item);
  return item;
}

// deps: { gmail, ai: aiSort|null, asks: aiAsks|null, brain, chats, now }
export async function syncOnce(store, deps, log = () => {}) {
  const { gmail, ai, brain, account } = deps;
  const now = deps.now || Date.now();
  const items = store.data.items;
  const { ids, complete } = await gmail.unreadIds();
  const unread = new Set(ids.map(id => itemId(account, id)));
  let added = 0;
  for (const id of ids) {
    const scopedId = itemId(account, id);
    const previous = items[scopedId];
    if (previous && !(previous.classificationPending && previous.state === 'new' && ai && deps.ready?.() !== false)) continue;
    const m = await gmail.getMessage(id);
    if ((m.labels || []).includes('SENT')) continue;
    let ctx = { wroteBefore: false, lastSent: '' };
    try {
      ctx = gmail.threadContext ? await gmail.threadContext(m.threadId, m.id) : { wroteBefore: await gmail.threadHasSent(m.threadId, m.id), lastSent: '' };
    } catch {}
    const message = account ? { ...m, id: scopedId, scope: { provider: 'gmail', account, messageId: m.id } } : m;
    const item = await classifyMail(store, message, { ai, ready: deps.ready, brain, ctx, now, log });
    // The local UI can acknowledge an item while provider reads are in flight.
    if (previous && previous.state !== 'new') continue;
    items[scopedId] = item;
    if (!previous) added++;
  }
  // Read in Gmail, Hestia or elsewhere: no longer unread there.
  if (complete) {
    for (const item of Object.values(items)) {
      if (item.account === account && (!item.provider || item.provider === 'gmail') && item.source !== 'whatsapp' && item.state === 'new' && !unread.has(item.id) && now - item.date < 29 * 864e5) { item.state = 'read-elsewhere'; item.doneAt = now; }
    }
  }
  if (deps.asks && gmail.sentIds) {
    try { await scanSentMail(store, deps, now, log); } catch (e) { log('sent mail: ' + e.message); }
  }
  forget(store, now);
  try { store.data.spam = await gmail.spamCount(); store.data.spamAccount = account; } catch {}
  store.data.lastSync = now;
  store.data.lastError = '';
  store.save();
  return { added, unread: ids.length };
}

// The mail he sent since the last look: does it ask for something he will wait on?
async function scanSentMail(store, { gmail, asks, brain, account, ready }, now, log) {
  const cursor = account ? ((store.data.sentByAccount ||= {})[account] ||= {}) : store.data;
  const after = cursor.sentAfter || now - FIRST_SENT_LOOK_BACK_MS;
  cursor.sentAfter = after;
  if (ready?.() === false) return;
  const seen = (cursor.sentSeen ||= {});
  let latest = after;
  let processed = 0;
  for (const id of await gmail.sentIds({ afterSec: after / 1000 - 60 })) {
    if (seen[id]) continue;
    if (processed++ >= 50) break;
    const m = await gmail.getMessage(id);
    const text = gmail.stripQuoted ? gmail.stripQuoted(m.text) : m.text;
    if (text.trim()) {
      const recipients = String(m.to || '').split(',').map(parseFrom);
      const notesList = [...new Set(recipients.flatMap((r) => whoIs(brain, r.email)))];
      const out = await asks({ channel: 'mail', to: m.to, subject: m.subject, text, date: dmy(m.date), sections: brain.sections || [], notesList, ...brainInput(brain) });
      if (asked(store, { ref: itemId(account, id), source: 'mail', provider: account && 'gmail', account, date: m.date, out, now })) log('Waiting For: recorded an outgoing mail request');
    }
    seen[id] = m.date || now;
    latest = Math.max(latest, m.date || 0);
  }
  cursor.sentAfter = Math.max(latest, after);
  for (const [id, t] of Object.entries(seen)) if (now - t > 7 * 864e5 && t < latest - 61_000) delete seen[id];
}

// The WhatsApp bursts that have settled: sorted by the AI, with the chat around them.
export async function sortChats(store, chats, { ai, asks, ready, brain, now = Date.now() }, log = () => {}) {
  let sorted = 0;
  for (const item of dueForSorting(store, now)) {
    if (ready?.() === false) break;
    const ids = (item.messages || []).slice(item.burstStart || 0);
    const msgs = ids.map((id) => chats.data.messages[id]).filter(Boolean);
    const first = Math.min(...msgs.map((m) => m.date), item.date);
    const own = Object.values(chats.data.messages).filter((m) => m.chat === item.chat && m.fromMe && m.date < first).sort((a, b) => a.date - b.date);
    const senders = [...new Set(msgs.map((m) => m.from))];
    const knownAs = [...new Set((item.group ? senders : [item.fromName]).flatMap((n) => whoIsNamed(brain, n)))];
    item.knownAs = knownAs;
    item.replyNeeded = false;
    item.replyContext = 'uncertain';
    const burst = burstText(chats, item);
    // Partial text cannot establish that the whole request is professional.
    if (ai && burst && burst.length <= 8000) {
      try {
        const before = conversationText(chats, item.chat, { until: first - 1 });
        const out = await ai({
          channel: 'whatsapp', group: item.group, from: item.group ? `${senders.join(', ')} in the group "${item.subject}"` : item.fromName,
          text: `${before}\n\n${burst}`,
          notes: notesAbout(brain, knownAs), wroteBefore: own.length > 0, lastSent: own.at(-1)?.text || '',
          mentionsMe: item.mentionsMe, ...brainInput(brain),
        });
        // The socket stays live while classification runs. New arrivals or
        // an answer from the phone invalidate the decision in flight.
        if (item.state !== 'new' || item.messages.at(-1) !== ids.at(-1)) continue;
        if (out) {
          item.project = out.project || '';
          item.important = out.important || item.mentionsMe;
          item.replyContext = replyContextFor(out);
          item.replyNeeded = item.replyContext === 'professional' && out.replyNeeded === true;
          item.summary = out.summary || item.summary;
          item.reason = out.reason || '';
          item.deadline = out.deadline || '';
          item.sortedBy = 'ai';
          if (out.answers?.length) answered(store, brain, item, out.answers, now);
        }
      } catch (e) { log('ai (whatsapp): ' + e.message); continue; }
    }
    for (const msg of msgs) msg.replyContext = item.replyContext;
    item.unsorted = false;
    item.grey = isGrey(item);
    sorted++;
  }
  // What he wrote, once he has stopped writing: does it ask for something?
  for (const { chat, ids } of dueAsks(chats, now)) {
    if (ready?.() === false) break;
    const mine = ids.map((id) => chats.data.messages[id]).filter(Boolean);
    const sent = mine.map(m => m.text).join('\n');
    if (asks && mine.length && sent.length <= 6000) {
      try {
        const before = conversationText(chats, chat, { until: mine[0].date - 1, limit: 15 });
        const name = chats.data.names[chat] || chat.split('@')[0];
        const out = await asks({
          channel: 'whatsapp', to: mine[0].group ? `the group "${name}"` : name, date: dmy(mine[0].date),
          text: `${before ? `The chat before:\n${before}\n\n` : ''}What Florian sent now:\n${sent}`,
          sections: brain.sections || [], notesList: whoIsNamed(brain, name), ...brainInput(brain),
        });
        for (const msg of mine) msg.replyContext = replyContextFor(out);
        if (asked(store, { ref: `wa:${mine.at(-1).id}`, source: 'whatsapp', date: mine.at(-1).date, out, now,
          echoIds: mine.map(whatsAppEchoId) })) {
          store.save();
          log('Waiting For: recorded an outgoing WhatsApp request');
        }
      } catch (e) { log('asks (whatsapp): ' + e.message); continue; }
    }
    doneAsks(chats, ids);
  }
  if (sorted) { chats.save(); store.save(); }
  return sorted;
}

function forget(store, now) {
  for (const [id, item] of Object.entries(store.data.items)) {
    if (item.state !== 'new' && now - (item.doneAt || item.seenAt) > KEEP_DAYS * 864e5) delete store.data.items[id];
  }
  store.data.waiting = (store.data.waiting || []).filter((e) => e.state === 'open' || now - (e.doneAt || e.at) < KEEP_DAYS * 864e5);
}

export function acknowledge(store, ids, now = Date.now()) {
  const done = [];
  for (const id of ids) {
    const item = store.data.items[id];
    if (item && item.state === 'new') { item.state = 'acknowledged'; item.doneAt = now; done.push(id); }
  }
  store.save();
  return done;
}

// What the view shows: open items first, codes on top, greyed ones last; and the read log.
export function view(store, visible = () => true) {
  const all = Object.values(store.data.items).filter(visible)
    .map(item => item.replyNeeded && !allowsReply(item) ? { ...item, replyNeeded:false } : item);
  const rank = (i) => (i.category === 'code' ? 0 : i.grey ? 2 : 1);
  const open = all.filter((i) => i.state === 'new').sort((a, b) => rank(a) - rank(b) || b.date - a.date);
  const log = all.filter((i) => i.state !== 'new').sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)).slice(0, 200);
  const waiting = (store.data.waiting || []).filter(visible).sort((a, b) => b.at - a.at).slice(0, 50);
  return { open, log, waiting, lastSync: store.data.lastSync, lastError: store.data.lastError, spam: store.data.spam };
}

// What needs an answer, for Hestia (docs/hestia-via-hermes.md, step 4): every item the sorting
// marked replyNeeded that Hestia has not taken yet, oldest first, mail and WhatsApp. Hestia
// opens a thread with a drafted reply for each and then marks it taken. A WhatsApp item
// carries the chat as text, since Hestia cannot read WhatsApp itself.
export function handoffList(store, chats = null, visible = () => true) {
  return Object.values(store.data.items)
    .filter((i) => visible(i) && i.provider !== 'outlook' && i.replyNeeded && !i.handedAt && allowsReply(i))
    .sort((a, b) => a.date - b.date)
    .map(({ id, provider, account, source, threadId, chat, group, fromName, fromEmail, subject, date, project, summary, deadline, important, replyContext, state }) => (source === 'whatsapp'
      ? { id, source, chat, group: Boolean(group), fromName, subject, date, project, summary, deadline, important, replyContext, state, text: chats ? burstText(chats, store.data.items[id]) : '' }
      : { id, provider, account, threadId, fromName, fromEmail, subject, date, project, summary, deadline, important, replyContext }));
}

export function markHanded(store, id, { thread = '' } = {}, now = Date.now()) {
  const item = store.data.items[id];
  if (!item) return false;
  if (!item.handedAt) { item.handedAt = now; item.hestiaThread = String(thread || ''); store.save(); }
  return true;
}

// Waiting For events for Hestia: the open ones, oldest first.
export const waitingOpen = (store) => (store.data.waiting || [])
  .filter(e => e.state === 'open' && (e.kind !== 'asked' || e.source !== 'whatsapp' || e.replyContext === 'professional'))
  .sort((a, b) => a.at - b.at);

// Hestia filed it (result: 'removed', 'added', 'gone', 'exists' …).
export function waitingDone(store, id, result = 'done', now = Date.now()) {
  const e = (store.data.waiting || []).find((x) => x.id === id);
  if (!e) return false;
  if (e.state === 'open') { e.state = 'done'; e.result = String(result).slice(0, 40); e.doneAt = now; store.save(); }
  return true;
}
