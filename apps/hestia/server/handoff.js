// Mail that needs an answer, handed over by Hermes (apps/hermes/docs/hestia-via-hermes.md,
// step 4; Florian's button, 07-12-2026: Hermes decides, live). While mail is read through
// Hermes, this asks Hermes every few minutes for the mails its sorting marked "reply
// needed", opens a thread for each with Claude drafting the reply, and tells Hermes it
// took it. The brain update then opens no reply threads of its own.
//
// Only on the computer that does the background work, and never for a mail that already
// has a reply thread here. When the hand-off first runs, mail older than a day is left
// alone: those were the brain update's to pick up.

import * as store from './store.js';
import * as runner from './runner.js';
import * as hermes from './hermes.js';
import { log } from './config.js';
import { getState, setState } from './state.js';

const EVERY_MS = 3 * 60_000;
const LOOK_BACK_MS = 24 * 3600_000;
const AT_MOST = 8; // per round, as the brain update did

// One thread for one mail: Claude reads it, drafts the reply and says what it needs.
export function openReplyThread({ threadId, subject, why, from = '', source = 'The brain update', provider }) {
  const thread = store.createThread({ title: `Reply: ${subject || 'a mail'}`.slice(0, 100), kind: 'mail-reply' });
  store.updateThread(thread.id, { mailThreadId: threadId, ...(provider ? { sessionProvider: provider } : {}) });
  runner.sendMessage(thread.id, [
    `A mail arrived that needs an answer from Florian. ${source} noticed it; he has not seen it yet.`,
    '',
    `Gmail thread id: ${threadId}`,
    `Subject: ${subject}`,
    ...(from ? [`From: ${from}`] : []),
    `What it is about: ${why}`,
    '',
    'Read the conversation with the mail tools and the notes in the vault that it concerns. Then draft the reply as a mail file, with this thread id in `reply-to-thread:`. In your message, tell Florian in two or three sentences who wrote and what they want, say that a draft is ready, and ask the one thing you need from him, if any.',
    'If the reply has to go out today (a deadline today or tomorrow, a call or meeting with the sender today, or they have waited too long already; check his calendar when a date matters), call mark_pressing with a one-line reason, so it reaches him while he focuses. Otherwise do not call it: the reply waits for Catch-up.',
  ].join('\n'), { auto: true });
  return thread;
}

// A WhatsApp chat that needs an answer (Florian, 07-12-2026: WhatsApp pulled by Hestia the
// same as mail). Hestia cannot read or send WhatsApp, so Hermes hands over the chat as text
// and Claude drafts the reply for him to copy into WhatsApp.
export function openWhatsAppThread({ item, why }) {
  const who = item.group ? `the group "${item.subject}"` : item.fromName;
  const thread = store.createThread({ title: `Reply: WhatsApp ${item.group ? item.subject : item.fromName}`.slice(0, 100), kind: 'mail-reply' });
  store.updateThread(thread.id, { waItem: item.id, waChat: item.chat || '' });
  runner.sendMessage(thread.id, [
    `A WhatsApp message in ${who} needs an answer from Florian. Hermes noticed it; he has not seen it yet.`,
    '',
    `What it is about: ${why}`,
    '',
    'The chat (his own messages marked "Florian", the new ones "(new)"):',
    '',
    '```',
    String(item.text || '(Hermes sent no text)').slice(0, 12_000),
    '```',
    '',
    'Read the notes in the vault that it concerns. Then draft his reply as a WhatsApp message, short and in the tone of the chat, in a file named `WhatsApp an <name>.md` holding only the text, since he copies it into WhatsApp himself (nothing here can send WhatsApp). In your message, tell him in two or three sentences who wrote and what they want, say that a draft is ready, and ask the one thing you need from him, if any.',
    'If the reply has to go out today (a date today or tomorrow, or they have waited too long already), call mark_pressing with a one-line reason. Otherwise do not call it.',
  ].join('\n'), { auto: true });
  return thread;
}

// A mail thread that already has a reply thread here: by its mark, or, for one a brain
// update opened before the mark existed (last two weeks only), by its first message.
function hasReplyThread(mailThreadId, now) {
  return store.listThreads().some((t) => t.kind === 'mail-reply' && (t.mailThreadId === mailThreadId
    || (!t.mailThreadId && now - (t.createdAt || 0) < 14 * 864e5
      && String(store.readMessages(t.id)[0]?.text || '').includes(`Gmail thread id: ${mailThreadId}`))));
}

// One round. Returns the threads opened. `now` and the Hermes calls can be given for tests.
export async function pollOnce({ now = Date.now(), list = hermes.handoff, taken = hermes.handoffTaken } = {}) {
  let since = getState().handoffSince;
  if (!since) { since = now - LOOK_BACK_MS; setState({ handoffSince: since }); }
  const opened = [];
  for (const item of await list()) {
    if (opened.length >= AT_MOST) break;
    if ((item?.date || 0) < since) continue;
    if (item?.source === 'whatsapp') {
      if (store.listThreads().some((t) => t.waItem === item.id)) { await taken(item.id, '').catch(() => {}); continue; }
      const why = [item.summary, item.deadline && `deadline ${item.deadline}`, item.project && `project ${item.project}`].filter(Boolean).join('; ') || 'Hermes marked it as needing a reply';
      const thread = openWhatsAppThread({ item, why });
      opened.push(thread.id);
      await taken(item.id, thread.id).catch((err) => log(`handoff: Hermes was not told about ${item.id}: ${err.message}`));
      continue;
    }
    if (!item?.threadId) continue;
    if (hasReplyThread(item.threadId, now)) {
      await taken(item.id, '').catch(() => {});
      continue;
    }
    const why = [item.summary, item.deadline && `deadline ${item.deadline}`, item.project && `project ${item.project}`].filter(Boolean).join('; ') || 'Hermes marked it as needing a reply';
    const thread = openReplyThread({ threadId: item.threadId, subject: item.subject, why, from: [item.fromName, item.fromEmail && `<${item.fromEmail}>`].filter(Boolean).join(' '), source: 'Hermes' });
    opened.push(thread.id);
    // If this fails, the thread is there and the next round sees it by its mail thread id.
    await taken(item.id, thread.id).catch((err) => log(`handoff: Hermes was not told about ${item.id}: ${err.message}`));
  }
  if (opened.length) log(`handoff: ${opened.length} mail(s) to answer from Hermes, a thread each`);
  return opened;
}

let timer = null;
let busy = false;
let saidDown = false;

// index.js: `mayRunHere` is link.mayRunBackground; `enabled` is whether mail goes through Hermes.
export function start({ mayRunHere = () => true, enabled = hermes.mailViaHermes } = {}) {
  stop();
  const round = async () => {
    if (busy || !enabled() || !mayRunHere()) return;
    busy = true;
    try {
      await pollOnce();
      if (saidDown) log('handoff: Hermes answers again');
      saidDown = false;
    } catch (err) {
      if (!saidDown) log(`handoff: ${err.message}`);
      saidDown = true;
    } finally { busy = false; }
  };
  timer = setInterval(round, EVERY_MS);
  timer.unref?.();
  setTimeout(round, 30_000).unref?.();
}

export function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}
