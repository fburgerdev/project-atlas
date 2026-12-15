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
    const {id,threadId}=JSON.parse(body);
    calls.push([req.url,threadId,id]);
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
  assert.deepEqual(calls,[['/api/next-actions/wake',t1.id,'old'],['/api/next-actions/defer',t1.id,'old']]);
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

test('wake resumes a linked conversation without another brief or duplicate deferred action', async t => {
  const {wake,defer} = await import('../server/nextactions.js');
  const thread=store.createThread({title:'Review',kind:'next-action',fields:{nextAction:{id:'a',linked:true,removed:true}}});
  store.appendMessage(thread.id,{role:'user',text:'Here is my existing work'});
  const calls=[];
  const server=http.createServer(async(req,res)=>{
    if(req.url==='/api/next-actions') return res.end(JSON.stringify({actions:[{id:'a',threadId:thread.id,show:'Review'}]}));
    let body='';
    for await(const part of req) body+=part;
    calls.push(JSON.parse(body));
    res.end('{"id":"a"}');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  gtd.init({athena:{url:'http://127.0.0.1:'+server.address().port}});
  await defer(thread.id,'Continue tomorrow');
  assert.equal(calls[0].id,'a');
  for(let i=0;i<2;i++){
    const resumed=await wake({id:'a'});
    assert.equal(resumed.id,thread.id);
    assert.equal(resumed.state,'ready');
    assert.equal(resumed.deferred,false);
    assert.equal(resumed.messageCount,2);
  }
});

test('mail review joins Athena but reads the digest with Hestia permissions, including revocation',async t=>{
  const {initHermes}=await import('../server/hermes.js');
  const {buildAppServer}=await import('../server/apptools.js');
  const tool=(await buildAppServer({})).tools.find(tool=>tool.name==='review_work_mail');
  process.env.ATLAS_GMAIL_ACCESS_DIR=root;
  fs.writeFileSync(path.join(root,'hestia.key'),'key');
  let allowed=true;
  const digest=[{provider:'gmail',account:'demo',identity:'one',subject:'Contract'}];
  initHermes({mail:'hermes'},{fetch:async(url,{headers})=>{
    if(url.endsWith('/api/gmail-access')) return Response.json({accounts:[{account:'demo',grants:[
      {app:'hestia',action:'read',allowed},{app:'hermes',action:'inbox-sync',allowed:true}]}]});
    assert.equal(headers.Authorization,allowed?'Bearer key':undefined);
    assert.ok(url.includes('digest=1'));
    return Response.json({digest,gmailRead:{account:'demo',allowed:true}},{headers:{'X-Atlas-Gmail-Read':'allowed'}});
  }});
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.pathname==='/api/mail/review') return Response.json({checks:[]});
    assert.equal(url.pathname,'/api/trees/gtd');
    return Response.json({revision:1,nodes:[{type:'next-action',title:'Review',details:{mailRequest:'one'}},
      {type:'waiting-for',title:'Signed contract',state:'resolved',details:{mailDelivery:'one'}},
      {type:'waiting-for',title:'Reopened',state:'waiting',details:{mailDelivery:'one'}}]});
  });
  gtd.init({athena:{url:'http://athena.test'}});
  const run=async()=>JSON.parse((await tool.handler({})).content[0].text);
  const [entry]=(await run()).entries;
  assert.equal(entry.task.title,'Review');
  assert.deepEqual(entry.resolved,['Signed contract']);
  allowed=false;
  assert.deepEqual((await run()).entries,[]);
});

test('advice is bound to the displayed revision, without exporting discussion or tool output',()=>{
  const question={id:'advice',question:'Keep waiting?'};
  reconcile('athena',[question]);
  const thread=store.listThreads().find(t=>t.card?.id==='advice');
  const advise=(revision,text)=>store.appendMessage(thread.id,{role:'assistant',reviewFor:{revision,question:question.question},
    parts:[{type:'tool',text:'hidden'},{type:'text',text}]});
  advise(0,'Check the draft');
  advise(0,'Discussion only');
  question.question='Keep waiting for the signed copy?';
  reconcile('athena',[question]);
  advise(1,'Keep waiting for a signature');
  const rows=()=>committedRecords().filter(r=>r.threadId===thread.id && r.decision);
  assert.deepEqual(rows().map(r=>r.decision.status).sort(),['superseded','unanswered']);
  answer(thread,{revision:1,choice:'keep'});
  const selected=rows().find(r=>r.decision.status==='answered');
  assert.equal(selected.decision.answer,'keep');
  assert.equal(selected.text,'Keep waiting for a signature');
  assert.doesNotMatch(JSON.stringify(rows()),/hidden|Discussion/);
});

test('Athena outline uses owner ranks, open waits and ideas without vault notes or generated labels',async t=>{
  const {projectTree}=await import('../server/projects.js');
  const tree={revision:12,nodes:[
    {type:'horizon-30000',details:{order:['0. [[Operations]]','1. [[Sales]] — Launch']}},
    {id:'a',title:'Sales',type:'area'},
    {id:'b',title:'Operations',type:'area'},
    {id:'p',title:'Pilot',parent:'a',type:'project',state:'paused',condition:'Waiting on supplier'},
    {id:'w',title:'Quote',parent:'p',type:'waiting-for',state:'waiting',details:{person:'Supplier',waitingOn:'Price',chaseBy:'2026-12-20',text:'private note'}},
    {id:'z',title:'Delivery',parent:null,type:'waiting-for',state:'waiting'},
    {id:'d',title:'Old',type:'waiting-for',state:'resolved'},
    {id:'x',title:'Archive',type:'waiting-for',state:'waiting',archived:true},
    {id:'s',title:'Trip',type:'someday',state:'someday'},
    {id:'o',title:'Finished',type:'someday',state:'done'}
  ]};
  const server=http.createServer((req,res)=>res.end(JSON.stringify(tree)));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  gtd.init({athena:{url:'http://127.0.0.1:'+server.address().port}});
  await gtd.refresh();
  const view=projectTree();
  assert.equal(view.revision,12);
  assert.equal(view.groups[0].rank,0);
  assert.equal(view.groups[1].rank,1);
  assert.equal(view.groups[0].projects[0].paused,true);
  assert.deepEqual(view.waiting.map(w=>[w.title,w.project]),[['Quote','Pilot'],['Delivery','']]);
  assert.equal(view.waiting[0].chaseBy,'2026-12-20');
  assert.deepEqual(view.someday.map(s=>s.short),['Trip']);
  assert.doesNotMatch(JSON.stringify(view),/private note|people|label/);
  assert.equal(fs.existsSync(path.join(root,'someday-labels.json')),false);
});
