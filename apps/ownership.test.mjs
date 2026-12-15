import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { consumer } from './echo-consumers.mjs';
import { collectGmailHistory, reconcileContacts } from './hermes/lib/contacts.mjs';
import { calendarService } from './chronos/lib/service.mjs';
import { transfer } from './ktesios/filing.mjs';

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-owner-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  return dir;
}

test('restarts respect the clock and a failed run keeps the prior revision',async t => {
  const dir = await temp(t);
  const intervalMs = 5 * 60_000;
  let now = 0;
  const seen = [];
  const tick = () => consumer('athena',dir,async revision => {
    seen.push(revision);
    if (seen.length === 2) throw Error('offline');
    return 'a';
  },() => now)();
  await tick();
  await tick();
  now += intervalMs;
  await assert.rejects(tick(),/offline/);
  now += intervalMs;
  await tick();
  assert.deepEqual(seen,[undefined,'a','a']);
  await consumer('agora',dir,() => assert.fail())();
});

test('phone and email join across channels, scoped Gmail stays private',() => {
  const people = [{id:'a',type:'person',title:'Alex',phones:['+49 12345678'],emails:['A@b.de']},
    {id:'b',type:'person',title:'Al',emails:['a@b.de']}];
  const mail = [{provider:'outlook',fromEmail:'a@b.de',date:10},{provider:'gmail',account:'private',fromEmail:'secret@b.de',date:30}];
  const nodes = reconcileContacts(people,mail,{messages:[{chat:'4912345678@s.whatsapp.net',date:20,fromMe:true}]});
  assert.equal(nodes.length,1);
  assert.deepEqual(nodes[0].previousIds,['b']);
  assert.ok(nodes[0].aliases.includes('Al'));
  assert.equal(nodes[0].lastCorrespondence.date,20);
});

test('correspondence import resumes across pages and separates provider accounts', async () => {
  const store = {data:{},save(){}};
  const gmail = {async api(route) {
    if (route.startsWith('/messages?')) return route.includes('pageToken=next')
      ? {messages:[{id:'b'}]} : {messages:[{id:'a'}],nextPageToken:'next'};
    const sent = route.startsWith('/messages/a?');
    return {internalDate:sent ? '100' : '200',labelIds:sent ? ['SENT'] : [],payload:{headers:[
      {name:sent ? 'To' : 'From',value:'Alex <alex@example.org>'},{name:'Subject',value:'private subject'}
    ]}};
  }};
  await collectGmailHistory(store,gmail,'account-a',10000);
  assert.equal(store.data.gmailHistory['account-a'].cursor,'next');
  await collectGmailHistory(store,gmail,'account-a',12000);
  const history = store.data.gmailHistory['account-a'];
  assert.equal(history.since,10000);
  assert.equal(history.messages.a.sent,true);
  assert.equal(history.messages.b.sent,false);
  assert.equal(history.messages.b.participants[0].email,'alex@example.org');
  assert.doesNotMatch(JSON.stringify(history),/private subject/);
  assert.equal(store.data.gmailHistory['account-b'],undefined);
});

test('Chronos seeds once, writes locally, and reads only active Athena chases',async t => {
  const core = await temp(t);
  const dir = path.join(core,'chronos');
  const file = path.join(core,'Calendar.md');
  const seed = '| When | What |\n| --- | --- |\n| 2026-12-10 | Meeting |\n';
  await fs.writeFile(file,seed);
  const waiting = {id:'w',state:'waiting',type:'waiting-for',title:'Reply',details:{chaseBy:'2026-12-11'}};
  const open = () => calendarService({core,dir,provider:{connected:()=>false},
    lookups:async () => ({athena:{enabled:true,nodes:[waiting,{...waiting,id:'r',state:'resolved'}]}})});
  const [row,chase] = await open().entries(true);
  assert.equal(chase.id,'chase-w');
  await open().mutate({op:'update',id:row.id,requestId:'rename',changes:{title:'Changed'}});
  assert.equal(await fs.readFile(file,'utf8'),seed);
  assert.deepEqual((await open().entries(true)).map(r => r.title),['Changed','Reply']);
});

test('receipt survives lost response, cleanup waits for verified bytes',async () => {
  const bytes = Buffer.from('document');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const job = {file:{id:'a',name:'test.txt',device:'old',hash}};
  let saved, writes = 0, cleanups = 0;
  const store = {list:async () => ({files:[]}), save:async () => { writes++; return {id:'f',revision:'r'}; }, read:async () => bytes};
  const persist = async value => { saved = structuredClone(value); };
  await assert.rejects(transfer(job,store,persist,async () => Buffer.from('changed')),/Source changed/);
  await assert.rejects(transfer(job,store,persist,async (_,op) => {
    if (op === 'fetch') return bytes;
    throw Error('offline');
  }),/offline/);
  assert.equal(saved.receipt.revision,'r');
  await transfer(saved,store,persist,async (_,op) => {
    assert.notEqual(op,'fetch');
    if (op === 'cleanup') cleanups++;
  });
  assert.equal(writes,1);
  assert.equal(cleanups,1);
  assert.equal(saved.done,true);
});

test('private upload is redacted for Echo and cleaned only on its recorded device',async t => {
  // A test launched by a managed worker can inherit the production profile.
  // Set both roots before import, then fail closed if config was already cached.
  const sandbox = await temp(t);
  const data = path.join(sandbox,'data'), uploads = path.join(sandbox,'uploads');
  for (const [key,value] of Object.entries({APP_AI_DATA:data,HESTIA_PRIVATE_UPLOADS:uploads})) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if(previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  assert.equal((await import('./hestia/server/config.js')).DATA_DIR,data);
  const {registerAttachments,privateRoot} = await import('./hestia/server/attachments.js');
  const store = await import('./hestia/server/store.js');
  const {committedRecords} = await import('./hestia/server/echo.js');
  const {randomUUID} = await import('node:crypto');
  assert.equal(privateRoot,uploads);
  const pending = path.join(privateRoot,'pending');
  await fs.mkdir(pending,{recursive:true});
  await fs.writeFile(path.join(pending,'note.txt'),'First. Second. Third.');
  const thread = store.createThread({title:'Upload'});
  const files = store.attachFiles(thread.id,[pending]);
  store.appendMessage(thread.id,{role:'user',text:'Save this test attachment',files});
  const sample = store.createThread({title:'Upload'});
  store.appendMessage(sample.id,{role:'user',text:'Keep this',files});
  assert.equal(store.isSampleUpload(sample),true);
  assert.equal(store.isSampleUpload(thread),false);
  assert.ok(!committedRecords().some(r=>r.threadId===sample.id));
  const {retryInputs} = await import('./hestia/server/retry-inputs.js');
  const original = path.join(sandbox,'transcripts');
  await fs.mkdir(original);
  const batch = {changed:[{thread:sample},{thread}],material:['- 2 thread files (saved)'],pressedAt:123};
  await fs.writeFile(path.join(original,'batch.json'),JSON.stringify(batch));
  await fs.writeFile(path.join(original,'Thread 01 Upload.md'),'test');
  await fs.writeFile(path.join(original,'Thread 02 Upload.md'),'real');
  const retry = await retryInputs(batch,original,sandbox,store.isSampleUpload);
  assert.deepEqual(retry.batch.changed,[{thread}]);
  assert.equal(retry.batch.pressedAt,123);
  assert.equal(retry.batch.material[0],'- 1 thread file (saved)');
  assert.deepEqual((await fs.readdir(retry.dir)).sort(),['Thread 02 Upload.md','batch.json']);
  assert.equal(await fs.readFile(path.join(original,'Thread 01 Upload.md'),'utf8'),'test');
  store.appendMessage(sample.id,{role:'user',text:'Real follow-up'});
  assert.equal(store.isSampleUpload(sample),false);
  const [file] = committedRecords().find(r => r.threadId === thread.id).attachments;
  assert.equal(files[0].summary,'First. Second.');
  assert.equal(file.summary,files[0].summary);
  assert.equal(file.hash,files[0].hash);
  const old = process.env.ATLAS_ATTACHMENT_KEY;
  process.env.ATLAS_ATTACHMENT_KEY = randomUUID();
  t.after(() => {
    if (old === undefined) delete process.env.ATLAS_ATTACHMENT_KEY;
    else process.env.ATLAS_ATTACHMENT_KEY = old;
  });
  let handle;
  registerAttachments({post:(_path,_json,handler) => { handle = handler; }},null,store);
  const receipt = {hash:file.hash,fileId:randomUUID(),revision:randomUUID()};
  function call(action,device=file.device) {
    return handle({headers:{authorization:'Bearer ' + process.env.ATLAS_ATTACHMENT_KEY},params:{id:file.id,action},
      body:{threadId:thread.id,hash:file.hash,device,receipt}}, {set(){},sendStatus:code=>code,send:bytes=>bytes});
  }
  assert.equal(call('fetch').toString(),'First. Second. Third.');
  assert.equal(call('locate'),200);
  assert.equal(store.readMessages(thread.id)[0].files[0].location.revision,receipt.revision);
  assert.equal(call('cleanup','other'),404);
  const source = store.uploadPath(thread.id,file.name);
  await fs.writeFile(source,'changed');
  assert.equal(call('cleanup'),409);
  assert.equal(await fs.readFile(source,'utf8'),'changed');
  await fs.writeFile(source,'First. Second. Third.');
  call('cleanup');
  assert.equal(store.uploadPath(thread.id,file.name),null);
});

test('the impact index connects owners, actual catalogs, Echo defaults and journey tests', async () => {
  const {impact} = await import('../scripts/impact.mjs');
  const graph = await impact();
  const files = new Set([graph.index]);
  for (const app of graph.apps) {
    assert.ok(app.entry.startsWith('apps/'+app.id+'/'),app.id);
    assert.ok(app.responsibility,app.id);
    for (const f of [app.entry,app.manifest,app.vision,app.catalog]) if (f) files.add(f);
  }
  for (const journey of graph.journeys) {
    assert.ok(journey.apps.length,journey.title);
    for (const file of journey.files) files.add(file);
  }
  for (const file of files) await fs.access(new URL('../'+file,import.meta.url));
  const result = await impact('apps/hestia/server/gtd.js');
  assert.equal(result.scope,'hestia');
  assert.ok(result.operations.some(o=>o.from==='hestia' && o.to==='athena' &&
    o.method==='POST' && o.route==='/api/instructions' && o.catalog==='apps/athena/lib/inspector.mjs'));
  assert.ok(result.echo.some(c=>c.reader==='athena' && c.sources.includes('hestia')));
  const linked = result.journeys.filter(j=>j.files.includes('apps/hestia/server/gtd.js'));
  assert.ok(linked.some(j=>j.tests.includes('apps/hestia/test/project-journey.test.mjs')));
  assert.deepEqual(result.journeys.slice(0,linked.length),linked);
  assert.equal((await impact('Daedalus')).scope,'deadalus');
  await assert.rejects(impact('unknown-app'),/Unknown app/);
});
