import { createHash } from 'node:crypto';
import * as store from './store.js';
import { redact, ensureExportRedaction } from './secrets.js';
import { log } from './config.js';

// Project only persisted, user-visible material. Drafts, model inputs, tools,
// copied spin-off history and worker threads never cross this boundary.
export function committedRecords() {
  const records = [];
  for (const thread of store.listThreads()) {
    if (thread.stackOf || thread.kind === 'stack-merge') continue;
    const add = (key, kind, author, text, ts) => {
      if (!text) return;
      records.push({ id: 'hestia:' + thread.id + ':' + key, threadId: thread.id, source: 'hestia',
        project: redact(thread.project || ''), title: redact(thread.title || ''), kind, author, text: redact(text), ts });
    };
    if (thread.card?.type === 'clarification' && thread.card.answer) {
      const { choice, text } = thread.card.answer;
      add('answer', 'clarification-answer', 'user', text || choice, thread.doneAt);
      Object.assign(records.at(-1), { clarificationId: thread.card.id, clarificationSource: thread.card.source, choice, question: redact(thread.card.question) });
    }
    const messages = thread.kind === 'card' ? [] : store.readMessages(thread.id).slice(thread.spunAt || 0);
    const artifacts = store.listArtifacts(thread.id);
    const ownEdit = v => v.by === 'you' && (!thread.spunFrom || v.ts >= thread.createdAt);
    if (!messages.some(m => m.role === 'user' && !m.auto) && !thread.notes?.text && !artifacts.some(a => a.versions.some(ownEdit))) continue;
    for (const m of messages) {
      if (m.role === 'assistant') {
        add(m.id, 'turn', 'assistant', (m.parts || []).filter(p => p.type === 'text').map(p => p.text).join('\n\n'), m.ts);
      } else if (m.role === 'user' && (!m.auto || m.confirm)) {
        add(m.id, 'turn', m.event && !m.confirm ? 'system' : 'user', m.text, m.ts);
        if (m.confirm && m.text) Object.assign(records.at(-1), { confirmation: {
          answer: m.confirm.answer, group: redact(m.confirm.group), line: redact(m.confirm.line), mid: m.confirm.mid || '' } });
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
