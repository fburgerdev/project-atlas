import * as store from './store.js';
import { filterQuestions } from './dismissals.js';

const cardsFor = source => store.listThreads().filter(t => t.card?.type === 'clarification' && t.card.source === source);
const failure = (status, message) => Object.assign(new Error(message), { status });

export function reconcile(source, requests) {
  const wanted = new Map();
  for (const { id, question, person, waitingOn, reason, firstActionFor } of requests) {
    if (typeof id !== 'string' || !id || typeof question !== 'string' || !question.trim()) throw new Error('Invalid clarification request');
    if ([person, waitingOn, reason, firstActionFor].some(value => value != null && typeof value !== 'string')) throw new Error('Invalid clarification context');
    const card = { type: 'clarification', source, id, question, person, waitingOn, reason, firstActionFor };
    if (wanted.has(id) && JSON.stringify(wanted.get(id)) !== JSON.stringify(card)) throw new Error('Conflicting clarification requests');
    wanted.set(id, card);
  }
  filterQuestions(source, wanted);
  // A handover can sync two host-created cards for the same request. Keep the
  // earliest final decision, or the oldest open card if neither was answered.
  const existing = cardsFor(source).sort((a, b) => Number(Boolean(b.card.answer)) - Number(Boolean(a.card.answer))
    || (a.doneAt || a.createdAt) - (b.doneAt || b.createdAt) || a.id.localeCompare(b.id));
  const seen = new Set();
  for (const thread of existing) {
    if (seen.has(thread.card.id)) { store.deleteThread(thread.id); continue; }
    seen.add(thread.card.id);
    const next = wanted.get(thread.card.id);
    wanted.delete(thread.card.id);
    if (thread.card.answer) continue;
    if (!next) {
      // Preserve the conversation if Athena withdraws a question mid-discussion.
      if (thread.kind === 'clarification' && (thread.messageCount || thread.state === 'working')) {
        if (!thread.withdrawn) store.updateThread(thread.id, { withdrawn:true,
          ...(thread.state === 'working' ? { doneAfter:true } : { state:'done', doneAt:Date.now() }) });
      } else store.deleteThread(thread.id);
    } else if (thread.withdrawn || JSON.stringify(next) !== JSON.stringify(thread.card)) {
      store.updateThread(thread.id, {
        ...(thread.withdrawn && { withdrawn:false, state:thread.state === 'working' ? 'working' : 'ready', doneAfter:false }),
        card:next, title:next.question, clarificationRevision:(thread.clarificationRevision || 0) + 1,
      });
    }
  }
  for (const card of wanted.values()) store.createThread({ kind: source === 'athena' ? 'clarification' : 'card', title: card.question, card });
}

export function answer(thread, input, inTurn = false) {
  if (thread?.card?.type !== 'clarification' || thread.withdrawn) throw failure(404, 'This question has been withdrawn.');
  const { choice } = input || {};
  const text = typeof input?.text === 'string' ? input.text.trim() : '';
  if ((thread.card.firstActionFor && choice === 'fulfilled') || !['fulfilled', 'keep', 'text'].includes(choice) || (choice === 'text' && !text)) throw failure(400, 'Choose an answer or write one.');
  const result = { id: thread.card.id, choice, ...(choice === 'text' && { text }) };
  if (thread.card.answer) {
    if (JSON.stringify(thread.card.answer) === JSON.stringify(result)) return thread;
    throw failure(409, 'This question already has a final answer.');
  }
  if (thread.state !== (inTurn ? 'working' : 'ready')) throw failure(409, 'This question is closed.');
  if ((input.revision || 0) !== (thread.clarificationRevision || 0)) throw failure(409, 'The question changed. Read the updated card.');
  return store.updateThread(thread.id, { card: { ...thread.card, answer: result, outcome: choice }, ...(inTurn ? { doneAfter:true } : { state:'done', archived:true }), doneAt: Date.now() });
}

export const answers = source => cardsFor(source).flatMap(t => t.card.answer ? [t.card.answer] : []);
