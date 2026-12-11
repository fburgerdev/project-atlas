import { createHash } from 'node:crypto';
import * as store from './store.js';
import { redact, ensureExportRedaction } from './secrets.js';
import { log } from './config.js';

const visibleUserTurn = message => message.role === 'user' && (!message.auto || message.confirm || message.humanReply);

// Project only persisted, user-visible material. Drafts, model inputs, tools,
// copied spin-off history and worker threads never cross this boundary.
export function committedRecords() {
  const records = [];
  for (const thread of store.listThreads()) {
    if (thread.stackOf || thread.kind === 'stack-merge') continue;
    const add = (key, kind, author, text, ts, metadata = {}) => {
      if (!text) return;
      records.push({ id: 'hestia:' + thread.id + ':' + key, threadId: thread.id, source: 'hestia',
        project: redact(thread.project || ''), title: redact(thread.title || ''), kind, author, text: redact(text), ts, ...metadata });
    };
    if (thread.card?.type === 'clarification' && thread.card.answer) {
      const { choice, text } = thread.card.answer;
      add('answer', 'clarification-answer', 'user', text || choice, thread.doneAt, {
        clarificationId: thread.card.id, clarificationSource: thread.card.source, choice, question: redact(thread.card.question) });
    }
    const messages = thread.kind === 'card' ? [] : store.readMessages(thread.id).slice(thread.spunAt || 0);
    const artifacts = store.listArtifacts(thread.id);
    const ownEdit = v => v.by === 'you' && (!thread.spunFrom || v.ts >= thread.createdAt);
    if (!messages.some(visibleUserTurn) && !thread.notes?.text && !artifacts.some(a => a.versions.some(ownEdit))) continue;
    let previousReply;
    const replies = new Map();
    for (const m of messages) {
      if (m.role === 'assistant') {
        const text = (m.parts || []).filter(p => p.type === 'text').map(p => p.text).join('\n\n');
        add(m.id, 'turn', 'assistant', text, m.ts);
        if (text) {
          previousReply = { id: m.id, author: 'assistant', text: redact(text).slice(-8000) };
          replies.set(m.id, previousReply);
        }
      } else if (visibleUserTurn(m)) {
        const author = m.event && !m.confirm ? 'system' : 'user';
        const reply = m.confirm?.mid ? replies.get(m.confirm.mid) : previousReply;
        const text = m.text || (m.files || []).map(file => 'Attached file: ' + file.name).join('\n');
        add(m.id, 'turn', author, text, m.ts, {
          ...(author === 'user' && reply && { replyTo: reply }),
          ...(m.confirm && { confirmation: { answer: redact(m.confirm.answer), group: redact(m.confirm.group),
            line: redact(m.confirm.line), mid: m.confirm.mid || '' } })
        });
      }
    }
    if (thread.notes?.text) add('note', 'turn', 'user', thread.notes.text, thread.notes.ts);
    for (const a of artifacts) {
      if (!/\.(md|txt)$/i.test(a.name)) continue;
      const v = a.versions.filter(ownEdit).at(-1);
      if (v) add('edit:' + createHash('sha256').update(a.name).digest('hex'), 'turn', 'user',
        'Edited file ' + a.name + ', version ' + v.v + ':\n' + (store.readArtifactText(thread.id, a.name, v.v) || ''), v.ts);
    }
  }
  return records.sort((a,b) => a.ts - b.ts || a.id.localeCompare(b.id));
}

export async function publication() {
  await ensureExportRedaction();
  return { version: 1, records: committedRecords() };
}

export function registerEchoExport(app, isLocal) {
  app.get('/api/echo/export', async (req, res, next) => {
    if (!isLocal(req) || req.headers.origin || req.headers.forwarded || req.headers['x-forwarded-for']) return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    try { res.json(await publication()); } catch (error) { next(error); }
  });
}

export function observeSaves(config) {
  const atlas = process.env.ATLAS_URL || config.atlas?.url || config.vault?.atlasUrl || 'http://127.0.0.1:4700';
  if (atlas === 'off') return;
  let timer;
  let retry;
  const signal = () => {
    if (timer) return;
    timer = setTimeout(async () => {
      timer = null;
      try {
        const response = await fetch(new URL('/api/echo/dirty', atlas), { method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({source:'hestia'}), signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error(String(response.status));
        clearTimeout(retry);
        retry = null;
      } catch (error) {
        log('Echo change notification: ' + error.message);
        if (!retry) retry = setTimeout(() => { retry = null; signal(); }, 30_000).unref();
      }
    }, 250);
    timer.unref();
  };
  store.events.on('message', signal);
  store.events.on('artifacts', signal);
  const marker = t => String(t.notes?.ts || '') + '/' + (t.card?.answer ? t.doneAt : '');
  const markers = new Map(store.listThreads().map(t => [t.id, marker(t)]));
  store.events.on('thread', t => {
    const next = marker(t);
    if ((markers.get(t.id) || '/') !== next) signal();
    markers.set(t.id, next);
  });
  store.events.on('thread-deleted', ({id}) => { markers.delete(id); signal(); });
  signal();
}
