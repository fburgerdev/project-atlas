import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clarificationCard, isSampleClarification } from '../public/clarification.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hestia-clarifications-'));
process.env.APP_AI_DATA = root;
process.env.HESTIA_PRIVATE_UPLOADS = path.join(root, 'private');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const store = await import('../server/store.js');
const { reconcile, answer, answers } = await import('../server/clarifications.js');

const request = { id: 'one', question: 'Did the document arrive?', person: 'Sam', waitingOn: 'Document', reason: 'Sam offered to send it' };
test('only legacy sample questions disappear from the inbox', () => {
  const sample = { ...request, type: 'clarification', source: 'beta', reason: 'Different evidence' };
  assert.ok(isSampleClarification(sample));
  assert.equal(isSampleClarification({ ...sample, source: 'athena' }), false);
  assert.equal(isSampleClarification({ ...sample, id: 'unrelated' }), false);
});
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

test('first action cards accept an action or a pause, never completion of a wait', async () => {
  const card = { ...request, id: 'action', firstActionFor: 'project', question: 'What is the first action?' };
  reconcile('athena', [card]);
  const thread = store.listThreads().find(t => t.card?.id === 'action');
  assert.throws(() => answer(thread, { choice: 'fulfilled' }), /Choose an answer/);
  const buttons = [];
  const h = (tag, attrs, ...children) => {
    if (tag === 'button') buttons.push({label:children[0],click:attrs.onclick});
    return { tag, ...attrs, children, value: '' };
  };
  clarificationCard(h, thread.card, input => answer(thread, input), assert.fail);
  assert.deepEqual(buttons.map(b => b.label), ['Leave paused','Set first action']);
  await buttons[0].click();
  assert.equal(answers('athena').find(a => a.id === card.id).choice, 'keep');
});

test('a late poll cannot withdraw a newly confirmed project question', async t => {
  const { refreshQuestions } = await import('../server/athena.js');
  const config = {athena:{url:'http://athena.test'}};
  const {promise,resolve} = Promise.withResolvers();
  let first = true;
  t.mock.method(globalThis,'fetch',async () => {
    if (first) { first=false; await promise; return Response.json({requests:[]}); }
    return Response.json({requests:[{...request,id:'recent',firstActionFor:'new'}]});
  });
  const slow = refreshQuestions(config);
  await refreshQuestions(config);
  resolve();
  await slow;
  assert.ok(store.listThreads().find(t=>t.card?.id==='recent'));
});

test('deleting a question survives a late poll and restart without hiding another source or revised evidence', async t => {
  const { dismiss } = await import('../server/dismissals.js');
  const { refreshQuestions } = await import('../server/athena.js');
  const { committedRecords } = await import('../server/echo.js');
  const q = { ...request, id:'dismiss-test' };
  const lookup = source => store.listThreads().find(t=>t.card?.id===q.id && t.card.source===source);
  const pending = Promise.withResolvers();
  t.mock.method(globalThis,'fetch',async () => pending.promise);
  reconcile('athena',[q]);
  const poll = refreshQuestions({athena:{url:'http://athena.test'}});
  const thread = lookup('athena');
  store.appendMessage(thread.id,{role:'user',text:'Sensitive discussion'});
  dismiss(thread);
  store.deleteThread(thread.id);
  pending.resolve(Response.json({requests:[q]}));
  await poll;
  store.loadThreads();
  reconcile('athena',[q]);
  reconcile('other',[q]);
  assert.ok(!lookup('athena'));
  assert.ok(lookup('other'));
  assert.ok(!answers('athena').some(a=>a.id===q.id));
  const records = () => committedRecords().filter(r=>r.threadId===thread.id);
  assert.equal(records().length,1);
  assert.doesNotMatch(JSON.stringify(records()), /Sensitive|Sam|document/);
  reconcile('athena',[{...q,reason:'New evidence'}]);
  assert.ok(lookup('athena'));
  assert.deepEqual(records(),[]);
  const revised = lookup('athena');
  answer(revised,{choice:'keep'});
  dismiss(revised);
  store.deleteThread(revised.id);
  reconcile('athena',[{...q,reason:'New evidence'}]);
  assert.ok(!lookup('athena'));
  assert.ok(!committedRecords().some(r=>r.threadId===revised.id));
  reconcile('athena',[]);
  reconcile('athena',[q]);
  assert.ok(lookup('athena'));
});
