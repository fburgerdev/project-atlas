import test from 'node:test';
import assert from 'node:assert/strict';
import * as store from '../server/store.js';
import { reconcile, answer, answers } from '../server/clarifications.js';
import { clarificationCard } from '../public/clarification.js';

const request = { id: 'one', question: 'Did the document arrive?', person: 'Sam', waitingOn: 'Document', reason: 'Sam offered to send it' };
test('one question per source and ID, immutable answers after reload, stale cards withdrawn', () => {
  reconcile('alpha', [request, request]);
  reconcile('beta', [request]);
  reconcile('alpha', [request]);
  assert.equal(store.listThreads().length, 2);
  const [a, b] = store.listThreads();
  reconcile('beta', [{ ...request, reason: 'Different evidence' }]);
  assert.throws(() => answer(b, { choice: 'fulfilled' }), /question changed/);
  answer(a, { choice: 'text', text: '  By post  ' });
  store.loadThreads();
  reconcile('alpha', []);
  reconcile('alpha', [request]);
  const final = store.getThread(a.id);
  store.createThread({ kind: 'card', title: request.question, card: { ...request, type: 'clarification', source: 'alpha' } });
  reconcile('alpha', [request]);
  assert.equal(store.listThreads().filter(t => t.card.source === 'alpha').length, 1);
  assert.equal(answer(final, { choice: 'text', text: 'By post' }), final);
  assert.throws(() => answer(final, { choice: 'keep' }), /final answer/);
  assert.deepEqual(answers('alpha'), [{ id: 'one', choice: 'text', text: 'By post' }]);
  reconcile('beta', []);
  assert.throws(() => answer(store.getThread(b.id), { choice: 'fulfilled' }), /withdrawn/);
  assert.deepEqual(answers('beta'), []);
});

test('the rendered controls submit both choices and custom text', async () => {
  const nodes = [];
  const h = (tag, attrs, ...children) => {
    const node = { tag, ...attrs, children, value: '', focus() {} };
    nodes.push(node);
    return node;
  };
  const submissions = [];
  clarificationCard(h, request, input => submissions.push(input), assert.fail);
  const click = label => nodes.find(n => n.tag === 'button' && n.children.includes(label)).onclick();
  await click('Mark fulfilled');
  await click('Keep waiting');
  await click('Submit answer');
  nodes.find(n => n.tag === 'textarea').value = ' On Monday ';
  await click('Submit answer');
  assert.deepEqual(submissions, [{ choice: 'fulfilled' }, { choice: 'keep' }, { choice: 'text', text: 'On Monday' }]);
});
