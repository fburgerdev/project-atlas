import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hestia-gtd-'));
process.env.APP_AI_DATA = root;
const { loadConfig } = await import('../server/config.js');
loadConfig();
const store = await import('../server/store.js');
const { committedRecords } = await import('../server/echo.js');
const { setSecrets } = await import('../server/secrets.js');
const { answer, reconcile } = await import('../server/clarifications.js');
const gtd = await import('../server/gtd.js');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('saved turns, confirmations, edits and clarification answers retain authors and IDs across reload', () => {
  setSecrets(new Map([['sample', 'private-value']]));
  const t = store.createThread({ title: 'Topic private-value' });
  store.appendMessage(t.id, {role:'user', auto:true, text:'internal startup'});
  store.appendMessage(t.id, {role:'user', text:'my private-value'});
  store.appendMessage(t.id, {role:'assistant', parts:[{type:'tool', text:'internal output'}, {type:'text', text:'response'}]});
  store.appendMessage(t.id, {role:'user', event:true, text:'clicked', confirm:{ answer:'yes', line:'line', group:'group' }});
  fs.writeFileSync(path.join(store.artifactsDir(t.id), 'page.md'), 'first');
  store.scanArtifacts(t.id, 'claude', {serve:['page.md']});
  store.saveArtifact(t.id, 'page.md', 'my edit');
  reconcile('athena', [{id:'request', question:'Arrived?'}]);
  answer(store.listThreads().find(t => t.card), {choice:'keep'});
  const records = committedRecords();
  assert.deepEqual(records.map(r => [r.kind,r.author]).sort(), [
    ['turn','user'],['turn','assistant'],['turn','user'],['turn','user'],['clarification-answer','user'],['artifact','system']
  ].sort());
  assert.ok(records.every(r => r.source === 'hestia'));
  assert.equal(records.find(r => r.kind === 'clarification-answer').clarificationId, 'request');
  assert.doesNotMatch(JSON.stringify(records), /internal|private-value/);
  assert.match(JSON.stringify(records), /secret:sample/);
  store.loadThreads();
  assert.deepEqual(committedRecords(), records);
});

test('human input retains attribution when delivered automatically or sent as a file alone', () => {
  const {id} = store.createThread({title:'Forwarded decision'});
  store.appendMessage(id,{role:'user',auto:true,text:'Automated dispatch'});
  store.appendMessage(id,{role:'user',auto:true,humanReply:true,text:'My decision',ts:20});
  store.appendMessage(id,{role:'user',text:'',files:[{name:'Report.md',size:10}],ts:30});
  assert.deepEqual(committedRecords().filter(r=>r.threadId===id).map(r=>[r.author,r.text]),[
    ['user','My decision'],['user','Attached file: Report.md']
  ]);
});

test('project group membership and paused state come from the owner', async t => {
  const tree = {revision:3,nodes:[{id:'a',title:'Area',type:'area'}, {id:'p',title:'Project',parent:'a',type:'project',state:'paused',condition:'Reply'}]};
  const server = http.createServer((req,res) => {
    assert.equal(req.url, '/api/trees/gtd');
    res.end(JSON.stringify(tree));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => server.close());
  gtd.init({athena:{url:'http://127.0.0.1:' + server.address().port}});
  await gtd.refresh();
  assert.equal(gtd.groups()[0].projects[0].paused, true);
  assert.equal(gtd.groups()[0].projects[0].about, 'Reply');
});

test('filing tools preserve GTD exports and allow non-tree context', async () => {
  const { buildPolicy } = await import('../server/policy.js');
  const policy = buildPolicy({mode:'extract', cwd:root, protectedPaths:gtd.protectedTreePaths.map(p => 'Core/' + p)});
  for (const p of ['Next Actions.md','Projects/Item.md','Horizons/Goals.md','Waiting For.md']) {
    assert.equal((await policy('Write', {file_path:'Core/' + p})).behavior,'deny');
    assert.equal((await policy('Bash', {command:'rm "Core/' + p + '"'})).behavior,'deny');
  }
  assert.equal((await policy('Write', {file_path:'Core/Context/Item.md'})).behavior,'allow');
  assert.equal((await policy('Bash', {command:'rm "Core/People/Obsolete.md"'})).behavior,'allow');
});

test('defer retries through Athena with the same operation identity after a lost response', async t => {
  const { defer, list } = await import('../server/nextactions.js');
  const calls = [];
  const server = http.createServer(async (req,res) => {
    if (req.url === '/api/next-actions') return res.end(JSON.stringify({actions:[{id:'owner-id',project:'Office',text:'Send draft',show:'Send draft'}]}));
    assert.equal(req.url, '/api/next-actions/defer');
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push(JSON.parse(body));
    if (calls.length === 1) return res.writeHead(503).end();
    res.end(JSON.stringify({id:'owner-id',revision:4}));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => server.close());
  gtd.init({athena:{url:'http://127.0.0.1:' + server.address().port}});
  const t1 = store.createThread({title:'Draft',project:'Office'});
  await assert.rejects(defer(t1.id,'Send draft'), /503/);
  assert.ok(!store.getThread(t1.id).deferred);
  assert.equal((await defer(t1.id,'Send draft')).athenaFiled,true);
  assert.deepEqual(calls[0],calls[1]);
  assert.equal(calls[0].threadId,t1.id);
  assert.equal((await list()).actions[0].id,'owner-id');
});

test('unfiled clicks from before the cutover are replayed once', async t => {
  const { reconcileEarlierClicks, list, defer } = await import('../server/nextactions.js');
  const calls = [];
  const server = http.createServer(async (req,res) => {
    if (req.method === 'GET') return res.end(JSON.stringify({actions:[{ id:'old',text:'Call',project:'Office' }]}));
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push([req.url,JSON.parse(body).threadId]);
    res.end('{}');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => server.close());
  gtd.init({athena:{url:'http://127.0.0.1:' + server.address().port}});
  const t1 = store.createThread({title:'Call',project:'Office',fields:{deferred:true,deferredAt:5,nextAction:{text:'Call',project:'Office',removed:false}}});
  const retired = store.createThread({ title: 'Archived work', kind: 'batch-builder', fields: {
    talosRetired: true, hidden: true, deferred: true, nextAction: { id: 'old', text: 'Call', project: 'Office' }
  } });
  assert.ok(!(await list()).deferred.some(t => t.id === retired.id));
  await assert.rejects(defer(retired.id), /retired builder/);
  await reconcileEarlierClicks();
  await reconcileEarlierClicks();
  assert.equal(retired.athenaFiled, undefined);
  assert.equal(retired.nextAction.removed, undefined);
  assert.deepEqual(calls,[['/api/next-actions/wake',t1.id],['/api/next-actions/defer',t1.id]]);
});

test('count repair cannot consume new input, malformed history or a different final prompt', () => {
  const example = () => {
    const thread = store.createThread({ title: 'Closed chat' });
    store.appendMessage(thread.id, { role: 'user', ts: 10, text: 'Closing note', unanswered: true });
    store.updateThread(thread.id, { state: 'done', doneAt: 12, messageCount: 2, lastUserAt: 2,
      lastUserTs: 11, extractedAt: 13, extractedCount: 1, unsent: ['Closing note'] });
    return thread;
  };
  const broken = example();
  fs.appendFileSync(path.join(root, 'threads', broken.id, 'messages.jsonl'), '{"role":"user"');
  const late = example();
  store.updateThread(late.id, { lastUserTs: 12 });
  const changed = example();
  store.updateThread(changed.id, { unsent: ['Different input'] });
  const unfiled = example();
  store.updateThread(unfiled.id, { extractedCount: 0 });
  assert.equal(store.reconcileFiledCounts(), 0);
  for (const thread of [broken, late, changed, unfiled]) {
    assert.equal(store.isUnfiled(thread), true);
    assert.equal(thread.lastUserAt, 2);
  }

  const valid = example();
  store.updateThread(valid.id, { notes: { ts: 15, text: 'Later note' } });
  assert.equal(store.reconcileFiledCounts(), 1);
  assert.equal(store.isUnfiled(valid), true, 'newer notes still need filing');
  assert.equal(store.reconcileFiledCounts(), 0);
  store.appendMessage(valid.id, { role: 'user', text: 'Next message' });
  assert.equal(valid.lastUserAt, 2);
  assert.equal(valid.extractedCount, 1);
  assert.equal(store.isUnfiled(valid), true);
});
