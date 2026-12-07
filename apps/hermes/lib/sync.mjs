// One sync: read the unread inbox, sort what is new, and notice what was read elsewhere.
// The store holds only what Hermes drew from a mail (sender, subject, category, project,
// summary, state), never the mail's text and never a login code.

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { rulesFor, parseFrom, isGrey } from './classify.mjs';
import { whoIs } from './brain.mjs';

const KEEP_DAYS = 30;

export function openStore(dir) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'items.json');
  let data = { items: {}, lastSync: 0, lastError: '', spam: 0 };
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

// deps: { gmail: { unreadIds, getMessage, threadHasSent, spamCount }, ai: aiSort|null, brain, now }
export async function syncOnce(store, deps, log = () => {}) {
  const { gmail, ai, brain } = deps;
  const now = deps.now || Date.now();
  const items = store.data.items;
  const { ids, complete } = await gmail.unreadIds();
  const unread = new Set(ids);
  let added = 0;
  for (const id of ids) {
    if (items[id]) continue;
    const m = await gmail.getMessage(id);
    if ((m.labels || []).includes('SENT')) continue;
    let threadSent = false;
    try { threadSent = await gmail.threadHasSent(m.threadId, m.id); } catch {}
    const sender = parseFrom(m.from);
    const knownAs = whoIs(brain, sender.email);
    const rules = rulesFor({ headers: m.headers, subject: m.subject, text: m.text, hasCalendar: m.hasCalendar, threadHasSent: threadSent, knownSender: knownAs.length > 0 });
    const item = {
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
      deadline: '',
      files: m.files || [],
      sortedBy: 'rules',
      state: 'new',
      seenAt: now,
    };
    // Every mail but a login code goes past the AI when it is there; newsletters too,
    // so one that matters is not greyed out unseen.
    if (ai && rules.category !== 'code') {
      try {
        const out = await ai({ from: m.from, subject: m.subject, text: m.text, rules, knownAs, projects: brain.projects, areas: brain.areas });
        if (out) {
          // The rules know best about replies and shipping; the AI about everything a person wrote.
          if (!['reply', 'shipping', 'invite'].includes(rules.category)) item.category = out.category === 'reply' ? 'personal' : out.category;
          if (out.project && item.category !== 'newsletter') { item.project = out.project; if (item.category === 'personal') item.category = 'project'; }
          item.important = out.important;
          item.replyNeeded = out.replyNeeded;
          item.summary = out.summary || item.summary;
          item.deadline = out.deadline || '';
          item.sortedBy = 'ai';
        }
      } catch (e) { log('ai: ' + e.message); }
    }
    if (rules.category === 'reply') item.important = true;
    item.grey = isGrey(item);
    items[id] = item;
    added++;
  }
  // Read in Gmail, Hestia or elsewhere: no longer unread there.
  if (complete) {
    for (const item of Object.values(items)) {
      if (item.source !== 'whatsapp' && item.state === 'new' && !unread.has(item.id) && now - item.date < 29 * 864e5) { item.state = 'read-elsewhere'; item.doneAt = now; }
    }
  }
  // Forget what was done more than KEEP_DAYS ago.
  for (const [id, item] of Object.entries(items)) {
    if (item.state !== 'new' && now - (item.doneAt || item.seenAt) > KEEP_DAYS * 864e5) delete items[id];
  }
  try { store.data.spam = await gmail.spamCount(); } catch {}
  store.data.lastSync = now;
  store.data.lastError = '';
  store.save();
  return { added, unread: ids.length };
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
export function view(store) {
  const all = Object.values(store.data.items);
  const rank = (i) => (i.category === 'code' ? 0 : i.grey ? 2 : 1);
  const open = all.filter((i) => i.state === 'new').sort((a, b) => rank(a) - rank(b) || b.date - a.date);
  const log = all.filter((i) => i.state !== 'new').sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)).slice(0, 200);
  return { open, log, lastSync: store.data.lastSync, lastError: store.data.lastError, spam: store.data.spam };
}

// Mail that needs an answer, for Hestia (docs/hestia-via-hermes.md, step 4): every item the
// sorting marked replyNeeded that Hestia has not taken yet, oldest first. Hestia opens a
// thread with a drafted reply for each and then marks it taken.
export function handoffList(store) {
  return Object.values(store.data.items)
    .filter((i) => i.replyNeeded && !i.handedAt)
    .sort((a, b) => a.date - b.date)
    .map(({ id, threadId, fromName, fromEmail, subject, date, project, summary, deadline, important }) => ({ id, threadId, fromName, fromEmail, subject, date, project, summary, deadline, important }));
}

export function markHanded(store, id, { thread = '' } = {}, now = Date.now()) {
  const item = store.data.items[id];
  if (!item) return false;
  if (!item.handedAt) { item.handedAt = now; item.hestiaThread = String(thread || ''); store.save(); }
  return true;
}
