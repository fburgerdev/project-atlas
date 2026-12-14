import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { treeStore } from '../../athena/lib/tree.mjs';
import { gtdOwner } from '../../athena/lib/gtd-owner.mjs';
import { waitingServer } from '../../athena/lib/http.mjs';

test('a tentative idea stays out of Athena until the user answers its Hestia card', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'athena-question-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.APP_AI_DATA = path.join(root, 'hestia');
  const { loadConfig } = await import('../server/config.js');
  loadConfig();
  const store = await import('../server/store.js');
  const { committedRecords } = await import('../server/echo.js');
  const { refreshQuestions } = await import('../server/athena.js');
  const { answer } = await import('../server/clarifications.js');
  const trees = treeStore(path.join(root, 'trees'));
  const chat = store.createThread({ title: 'Plans' });
  store.appendMessage(chat.id, { role: 'user', text: 'I should learn Spanish at some point.' });
  const question = 'Add learning Spanish to Someday?';
  // Simulate Echo delivery and model decisions. Use the actual question API,
  // card storage, attributed Hestia export and Athena transaction.
  let page = { cursor: 'first', records: committedRecords().map(r => ({ ...r, version: '1' })) };
  const owner = gtdOwner({
    trees, boundary: async () => 'base', importGraph: async () => ({ nodes: [] }),
    changes: async () => page,
    context: async () => [],
    assess: async ({ record, request }) => {
      if (record.kind === 'turn') return { outcome: 'clarify', question, reason: 'Tentative intention' };
      assert.equal(record.kind, 'clarification-answer');
      assert.equal(request.question, question);
      assert.equal(request.id, record.clarificationId);
      assert.equal(record.text, 'Yes, put it in Someday.');
      return { outcome: 'apply', reason: 'Explicit answer',
        commands: [{ op: 'add', type: 'someday', title: 'Learn Spanish' }] };
    },
  });
  const server = waitingServer(owner, trees);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.drain());
  const config = { athena: { url: 'http://127.0.0.1:' + server.address().port } };
  await owner.round();
  await refreshQuestions(config);
  await refreshQuestions(config);
  const cards = store.listThreads().filter(thread => thread.card?.source === 'athena');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].card.question, question);
  assert.deepEqual(trees.read('gtd').nodes, []);

  answer(cards[0], { choice: 'text', text: 'Yes, put it in Someday.' });
  const reply = committedRecords().find(r => r.kind === 'clarification-answer');
  assert.equal(reply.clarificationId, cards[0].card.id);
  for (const cursor of ['second', 'replay']) {
    page = { cursor, records: [{ ...reply, version: '2' }] };
    await owner.round();
    assert.deepEqual(owner.work().requests, []);
    assert.deepEqual(trees.read('gtd').nodes.map(n => [n.title, n.state]), [['Learn Spanish', 'someday']]);
  }
});

test('Athena retires an old failed edit in Hestia without deleting the discussion or asking about a confused reply',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'athena-withdraw-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  process.env.APP_AI_DATA=path.join(root,'hestia');
  const {loadConfig}=await import('../server/config.js');
  loadConfig();
  const store=await import('../server/store.js');
  const {reconcile}=await import('../server/clarifications.js');
  const {refreshQuestions}=await import('../server/athena.js');
  const {committedRecords}=await import('../server/echo.js');
  const trees=treeStore(path.join(root,'trees'));
  const reaction='I don’t understand what’s happening here.';
  const source=store.createThread({title:'Plans'});
  store.appendMessage(source.id,{role:'assistant',parts:[{type:'text',text:'Should I close this project?'}]});
  store.appendMessage(source.id,{role:'user',text:reaction});
  const record=committedRecords().find(r=>r.text===reaction);
  assert.ok(record.replyTo);
  const legacy={id:'legacy',question:'What should change in Athena for “'+reaction+'”?'};
  reconcile('athena',[legacy]);
  const old=store.listThreads().find(t=>t.card?.id===legacy.id);
  store.appendMessage(old.id,{role:'user',text:'Please explain.'});
  const owner=gtdOwner({trees,boundary:async()=>'before',importGraph:async()=>({nodes:[]}),
    changes:async()=>({cursor:'after',records:[{...record,version:'after'}]}),
    assess:async()=>assert.fail('The previous suggestion does not authorize an edit')});
  await owner.ready();
  trees.transaction('gtd',tree=>{
    tree.echo.requests.legacy={...legacy,record};
    return {};
  });
  await owner.round();
  const server=waitingServer(owner,trees);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.drain());
  const config={athena:{url:'http://127.0.0.1:'+server.address().port}};
  await refreshQuestions(config);
  await refreshQuestions(config);
  assert.equal(store.getThread(old.id)?.withdrawn,true);
  assert.equal(store.getThread(old.id)?.state,'done');
  assert.equal(store.listThreads().filter(t=>t.card?.source==='athena' && !t.withdrawn && !t.card.answer).length,0);
  assert.deepEqual(trees.read('gtd').nodes,[]);
});
