import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {once} from 'node:events';
import {bootstrap,access,change,identify,lend,channels} from '../access.mjs';
import {handler} from '../company.mjs';
import {company} from '../../hestia/company/workspace.mjs';
import {records} from '../../hestia/company/store.mjs';
import {sources} from '../../hestia/company/sources.mjs';
import {waitingServer} from '../../athena/lib/http.mjs';
import {treeStore} from '../../athena/lib/tree.mjs';
import {calculate} from '../../hestia/company/assistant.mjs';

const identity=id=>({login:id+'@example.org',device:id+'-laptop'});
const person=(id,roles)=>({kind:'employee',id,name:id,login:identity(id).login,devices:[id+'-laptop',id+'-phone'],roles});
const rule=(role,path,level)=>({kind:'rule',role,path,level});
function setup() {
  const org=bootstrap('pilot',person('admin',['company']));
  for(const a of [
    {kind:'role',id:'sales',name:'Sales',parent:'company',channels:['Outlook:sales']},
    {kind:'role',id:'accounts',name:'Accounts',parent:'sales'},
    {kind:'role',id:'finance',name:'Finance',parent:'company'},
    person('anna',['accounts']),person('max',['finance']),person('alex',['sales','finance']),
    rule('company','Knowledge/Guide.md',1),rule('sales','Knowledge/Customers',2),
    rule('sales','Knowledge/Customers/Margin.md',0),rule('finance','Knowledge/Customers/Margin.md',1)
  ]) change(org,a);
  return org;
}
test('roles inherit, explicit exceptions resolve per role, lending never chains or survives revocation',()=>{
  const org=setup(),margin='Knowledge/Customers/Margin.md';
  assert.equal(identify(org,{...identity('anna'),device:'anna-phone'}),'anna');
  assert.throws(()=>identify(org,{...identity('anna'),device:'max-phone'}));
  assert.equal(access(org,'anna',margin),0);
  assert.equal(access(org,'alex',margin),1);
  assert.equal(access(org,'anna','Knowledge/Customers/Scope.md'),2);
  assert.equal(access(org,'max','Knowledge/Customers/Scope.md'),0);
  assert.deepEqual(channels(org,'anna'),['Outlook:sales']);
  assert.throws(()=>access(org,'anna','Knowledge/Customers/../Margin.md'));
  assert.throws(()=>change(org,{kind:'role',name:'Sales',id:'sales',parent:'accounts'}));
  const root='Knowledge/Customers';
  lend(org,'anna',{to:'max',path:root,until:20},10);
  assert.equal(access(org,'max',root,15),1);
  assert.throws(()=>lend(org,'max',{to:'alex',path:root,until:20},15));
  assert.equal(access(org,'max',root,20),0);
  change(org,rule('sales',root,0),16);
  change(org,rule('sales',root,2),17);
  assert.equal(access(org,'max',root,18),0);
});

async function fixture(t,model,workflow) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'company-'));
  if (workflow) {
    fs.mkdirSync(path.join(root,'trees',workflow),{recursive:true});
    fs.writeFileSync(path.join(root,'trees',workflow,'AGENT.md'),'Track customer work');
  }
  const trees=treeStore(path.join(root,'trees'));
  const server=waitingServer({},trees);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();fs.rmSync(root,{recursive:true,force:true});});
  const store=records(root);
  store.save('organization.json',setup());
  const api={...sources({home:root,workflow,athena:'http://127.0.0.1:'+server.address().port}),
    snapshot:async()=>({sha:'a',files:['Knowledge/Customers/Margin.md','Knowledge/Guide.md','Threads/Anna.md','System/private.md']}),
    open:async()=>({sha:'a',text:'Approved [hidden](link)'}),
    mail:async()=>[{channel:'Outlook:sales',text:'Order'},{channel:'Outlook:finance',text:'Secret'}]};
  const service=company({store,api,workspace:'pilot',model});
  const call=(who,op,data={})=>service.dispatch(identity(who),{op,...data});
  const act=async(who,action,thread)=>{
    const {token}=await call(who,'preview',{action,thread});
    return call(who,'confirm',{token});
  };
  return {call,act,store,service,api,trees,root};
}

test('two employees, one Athena assignment, two clarification rounds and one private result after replay',async t=>{
  const {call,act,store,api}=await fixture(t);
  const a=await call('anna','state');
  assert.deepEqual(a.files,['Knowledge/Guide.md']);
  assert.deepEqual(a.mail.map(m=>m.text),['Order']);
  await assert.rejects(call('anna','read',{path:'Knowledge/Customers/Margin.md'}));
  assert.equal((await call('anna','read',{path:'Knowledge/Guide.md'})).text,'Approved ');
  const {thread}=await call('anna','chat',{body:'Private notes'});
  const {task}=await act('anna',{kind:'delegate',to:'max',text:'Check price'},thread);
  const max=(await call('max','state')).threads[0];
  assert.notEqual(thread,max.id);
  assert.doesNotMatch(JSON.stringify(max),/Private notes/);
  await assert.rejects(call('max','close',{thread}));
  await assert.rejects(call('anna','state',{as:'max'}));
  for(let i=1;i<=3;i+=2) {
    await act('max',{kind:'clarify',id:task,text:'Which item?',revision:i},max.id);
    assert.equal((await api.tasks())[0].owner,'anna');
    await act('anna',{kind:'answer',id:task,text:'Oats',revision:i+1},thread);
  }
  await act('max',{kind:'complete',text:'Approved',id:task,revision:5},max.id);
  for(let i=0;i<2;i++) {
    const {threads,tasks}=await call('anna','state');
    assert.equal(threads.length,1);
    assert.equal(tasks.length,1);
    assert.equal(tasks[0].state,'done');
    assert.equal(threads[0].messages.filter(m=>m.body==='Approved').length,1);
  }
  const restart=company({store,api,workspace:'pilot'});
  assert.equal((await restart.dispatch(identity('anna'),{op:'state'})).threads[0].id,thread);
});

test('policy preview is principal, device and revision bound, admin acting as an employee has that scope',async t=>{
  const {call,act}=await fixture(t);
  const action={kind:'policy',change:rule('finance','Knowledge/Guide.md',2)};
  await assert.rejects(call('anna','preview',{action}));
  await assert.rejects(call('admin','preview',{as:'anna',action}));
  const {token}=await call('admin','preview',{action});
  await assert.rejects(call('max','confirm',{token}));
  await act('admin',{kind:'policy',change:rule('finance','Knowledge/Guide.md',0)});
  await assert.rejects(call('admin','confirm',{token}));
  await act('admin',{kind:'policy',change:{...person('anna',['sales']),active:false}});
  await assert.rejects(call('anna','state'));
});

test('change during model turn discards stale result and a scheduled assignment uses personal instructions',async t=>{
  const inputs=[];
  let resolve;
  const {call,act,service}=await fixture(t,async messages=>{
    inputs.push(JSON.stringify(messages));
    if(inputs.length===1)return {content:'Draft'};
    return new Promise(r=>resolve=r);
  });
  await call('max','preferences',{instructions:'Use tables',background:true});
  await act('anna',{kind:'delegate',to:'max',text:'Check the quote'});
  await service.review();
  assert.match(inputs[0],/Use tables/);
  assert.doesNotMatch(inputs[0],/Order/);
  const pending=call('max','chat',{body:'Read it'});
  while(!resolve)await new Promise(r=>setTimeout(r,5));
  await act('admin',{kind:'policy',change:rule('finance','Knowledge/Customers/Margin.md',0)});
  resolve({content:'Stale result'});
  await pending;
  assert.doesNotMatch(JSON.stringify(await call('max','state')),/Stale result/);
});

test('employee HTTP boundary ignores forwarded identity, rejects cross-site writes and direct app routes',async t=>{
  const {service}=await fixture(t);
  const server=http.createServer((req,res)=>handler(service,'http://127.0.0.1:'+server.address().port,()=>identity('anna'))(req,res));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const post=site=>fetch(origin+'/api',{method:'POST',headers:{origin:site,'content-type':'application/json','tailscale-user-login':'admin'},body:'{"op":"state","id":"admin"}'});
  assert.equal((await post('https://other.invalid')).status,403);
  assert.equal((await (await post(origin)).json()).id,'anna');
  assert.equal((await fetch(origin+'/api/state')).status,403);
});

test('offline calculation sees only selected working files',{skip:!process.env.ATLAS_TEST_BWRAP},async()=>{
  assert.equal(await calculate('import os;print(os.listdir(),os.path.exists("/etc/passwd"))',[{name:'Draft.md',body:'test'}]),"['Draft.md'] False\n");
});

test('employee knowledge invalidates exclusions and exported conversations omit them',async t=>{
  const {companyEcho}=await import('../../mnemo/lib/company-echo.mjs');
  const {knowledge,reviewNotes}=await import('../../mnemo/lib/company-review.mjs');
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'company-echo-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const root=path.join(home,'apps/agora/Company');
  fs.mkdirSync(root,{recursive:true});
  const store=records(root);
  store.save('organization.json',setup());
  const thread=store.create('anna','Secret');
  store.append(thread,'user','Secret','anna');
  const run=()=>reviewNotes(store,'anna',async messages=>({content:messages.at(-1).content}),()=>{});
  assert.equal(await run(),1);
  assert.equal(await run(),0);
  thread.messages[0].excluded=true;
  store.append(thread,'user','Public decision','anna');
  assert.deepEqual(knowledge(store,'anna'),[]);
  await run();
  assert.doesNotMatch(knowledge(store,'anna').join(),/Secret/);
  const out=path.join(home,'out');
  await companyEcho(home,out);
  const file=fs.readdirSync(out,{recursive:true}).find(f=>f.endsWith('.md'));
  const published=fs.readFileSync(path.join(out,file),'utf8');
  assert.match(published,/Public decision/);
  assert.doesNotMatch(published,/Secret|@example.org/);
});

test('outgoing delivery is scoped and an unconfirmed response blocks replay',async t=>{
  const {delivery}=await import('../../hermes/lib/company-delivery.mjs');
  const {store,root}=await fixture(t);
  const tokenFile=path.join(root,'mock-token');
  fs.writeFileSync(tokenFile,'fixture');
  const send=delivery(store,[{mailbox:'test@example.org',tokenFile}],async()=>{throw Error('offline');});
  const msg={channel:'Outlook:test@example.org',to:'test@example.org',subject:'Test',body:'Hello'};
  await assert.rejects(send({...msg,channel:'other'},'a'),/No sending/);
  await assert.rejects(send(msg,'b'),/unconfirmed/);
  await assert.rejects(send(msg,'c'),/duplicate/);
});

test('personal reminders stay in Athena and only appear on the assigned calendar',async t=>{
  const {act,call,trees}=await fixture(t);
  const {task}=await act('max',{kind:'reminder',text:'Prepare for interview',date:'2027-01-15'});
  assert.equal(trees.read('oater').delegations[0].id,task);
  assert.equal((await call('max','state')).calendar[0].title,'Prepare for interview');
  assert.deepEqual((await call('anna','state')).calendar,[]);
  await act('max',{kind:'complete',text:'Done',id:task,revision:1});
  assert.deepEqual((await call('max','state')).calendar,[]);
});

test('open views detect access changes and company instructions stay in the shared AGENT.md',async t=>{
  const {act,call,store}=await fixture(t);
  const a=await call('anna','state');
  assert.equal((await call('anna','access')).generation,a.generation);
  await act('admin',{kind:'policy',change:{kind:'company',instructions:'Start with the decision.'}});
  assert.equal(store.load('AGENT.md'),'Start with the decision.');
  assert.equal((await call('admin','state')).organization.instructions,'Start with the decision.');
  assert.notEqual((await call('anna','access')).generation,a.generation);
  await act('admin',{kind:'policy',change:{...person('anna',['sales']),active:false}});
  await assert.rejects(call('anna','access'));
});

test('the agent finds only authorized paths beyond its initial list',async()=>{
  const {employeeTools}=await import('../../hestia/company/assistant.mjs');
  const files=Array.from({length:550},(_,i)=>'Knowledge/Project '+i+'.md');
  const tools=employeeTools({projection:{files},verify:()=>{}});
  const result=await tools.call({name:'echo_find',arguments:{query:'project 534'}});
  assert.deepEqual(JSON.parse(result.content[0].text),['Knowledge/Project 534.md']);
});

test('automatic revisions require explicit permission in the same thread for an unchanged file',async t=>{
  let serial=0;
  const {call,store}=await fixture(t,async messages=>{
    if(messages.at(-1).role==='tool')return {content:'Draft'};
    const action=JSON.stringify({kind:'document',name:'Plan.md',body:'Draft '+(++serial)});
    return {tool_calls:[{id:'p',function:{name:'propose',arguments:JSON.stringify({action})}}]};
  });
  const start=async thread=>(await call('max','chat',{thread,body:'Please revise'})).thread;
  const thread=await start();
  assert.deepEqual(store.working('max'),[]);
  const preview=()=>call('max','preview',{thread,action:store.thread('max',thread).proposal});
  const first=await preview();
  await call('max','confirm',{token:first.token,remember:true});
  await start(thread);
  assert.equal(store.working('max')[0].body,'Draft 2');
  const other=await start();
  assert.equal(store.working('max')[0].body,'Draft 2');
  store.document('max',other,'Plan.md','Manual edit');
  await start(thread);
  assert.equal(store.working('max')[0].body,'Manual edit');
  const stale=await preview();
  store.document('max',other,'Plan.md','New version');
  await assert.rejects(call('max','confirm',{token:stale.token}),/Document changed/);
  await call('max','stopAutoDocument',{thread});
  assert.equal(store.thread('max',thread).autoDocument,undefined);
});

test('workflow proposals bind the parent and revision, including the next card that would activate',async t=>{
  const {act,call,trees}=await fixture(t);
  const add=async(type,title,parent)=>(await act('admin',{kind:'create',type,title,parent})).receipt.id;
  const process=await add('process','Sales');
  const item=await add('case','First order',process);
  const id=await add('card','Check order',item);
  const next=await add('card','Send invoice',item);
  await assert.rejects(call('max','preview',{action:{kind:'create',type:'card',title:'Hidden',parent:item}}));
  const card={kind:'advance',id,title:'Check order',state:'queued',next:'ready'};
  await act('admin',card);
  const action={...card,state:'ready',next:'done'};
  const review=await call('admin','preview',{action});
  assert.match(review.description,/Send invoice/);
  await add('process','Service');
  await assert.rejects(call('admin','confirm',{token:review.token}));
  await act('admin',action);
  assert.equal(trees.read('oater').nodes.find(n=>n.id===next).state,'ready');
});

test('Gmail sends only the reviewed text on the configured connection and records acceptance once',async t=>{
  const {delivery}=await import('../../hermes/lib/company-delivery.mjs');
  const {store,root}=await fixture(t);
  const tokenFile=path.join(root,'mock-token');
  fs.writeFileSync(tokenFile,'fixture');
  let attempts=0;
  const send=delivery(store,[{provider:'Gmail',mailbox:'trial@example.org',tokenFile}],async(url,request)=>{
    assert.equal(url,'https://gmail.googleapis.com/gmail/v1/users/trial%40example.org/messages/send');
    const mime=Buffer.from(JSON.parse(request.body).raw,'base64url').toString();
    assert.match(mime,/To: recipient@example.org\r\n/);
    assert.doesNotMatch(mime,/\r\nBcc:/i);
    assert.equal(Buffer.from(mime.split('\r\n\r\n')[1],'base64').toString(),'Héllo!');
    attempts++;
    return Response.json({id:'msg-1'});
  });
  const a={channel:'Gmail:trial@example.org',to:'recipient@example.org',body:'Héllo!',subject:'Review'};
  await assert.rejects(send({...a,to:'first@example.org\r\nBcc: extra@example.org'},'a'));
  await assert.rejects(send({...a,channel:'Outlook:trial@example.org'},'b'));
  await send(a,'c');
  await assert.rejects(send(a,'d'),/accepted/);
  assert.equal(attempts,1);
});

test('setup separates server credentials, rejects public listeners and cannot reset an existing company',async t=>{
  const {setupCompany}=await import('../setup.mjs');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'pilot-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const dir=path.join(tmp,'trial'),home=path.join(dir,'data-project-atlas');
  fs.mkdirSync(home,{recursive:true});
  fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({instance:'trial',run:['agora','athena']}));
  const file=path.join(tmp,'setup.json');
  const profile={hostname:'server.test.ts.net',port:9443,cert:path.join(tmp,'cert'),key:path.join(tmp,'key'),
    admin:person('admin',['company']),provider:{url:'https://example.test/chat',model:'test',token:'fake-token'}};
  const configure=address=>{
    fs.writeFileSync(file,JSON.stringify({...profile,address}));
    setupCompany(dir,file);
  };
  assert.throws(()=>configure('0.0.0.0'));
  assert.deepEqual(fs.readdirSync(home),[]);
  configure('100.80.1.1');
  const root=path.join(home,'apps/agora/Company');
  const local=path.join(dir,'company.local.json');
  assert.match(fs.readFileSync(local,'utf8'),/fake-token/);
  assert.doesNotMatch(fs.readFileSync(path.join(root,'organization.json'),'utf8'),/fake-token/);
  fs.renameSync(local,local+'.backup');
  assert.throws(()=>configure('100.80.1.1'),/Existing company policy/);
  fs.renameSync(path.join(root,'organization.json'),path.join(tmp,'organization.json'));
  assert.throws(()=>configure('100.80.1.1'),/Restore/);
});

test('one company workflow scopes hierarchy, permissions, writes and assignments together',async t=>{
  const {act,call,store,trees}=await fixture(t,undefined,'team');
  const org=store.load('organization.json');
  change(org,rule('finance','Productivity/oater',2));
  change(org,rule('sales','Productivity/team',2));
  store.save('organization.json',org);
  const create={kind:'create',type:'branch',title:'Customer work'};
  await act('anna',create);
  assert.equal((await call('anna','state')).nodes[0].title,create.title);
  assert.deepEqual((await call('max','state')).nodes,[]);
  await assert.rejects(call('max','preview',{action:create}));
  await act('anna',{kind:'reminder',text:'Send quote',date:'2027-01-15'});
  assert.equal(trees.read('team').delegations.length,1);
  assert.equal(trees.read('oater').delegations,undefined);
  assert.deepEqual(trees.read('oater').nodes,[]);
  for(const workflow of ['gtd','../gtd','a/b','']) assert.throws(()=>sources({workflow}));
});

test('employee catalog scopes queries to the projection and rechecks access after reads',async()=>{
  const {employeeTools}=await import('../../hestia/company/assistant.mjs');
  let authorized=true;
  const scope=employeeTools({
    api:{open:async()=>{authorized=false;return {sha:'current',text:'revoked'};}},
    projection:{sha:'current',files:['Knowledge/Team.md'],mail:[],
      nodes:[{id:'one',title:'Quote',path:'restricted parent',type:'card',level:2}],
      calendar:[{title:'Appointment',start:'2026-12-15',notes:'private detail'}]},
    files:[],verify:()=>{if(!authorized) throw Error('revoked');}
  });
  const missing=employeeTools({projection:{unavailable:['Athena','Assignments']}});
  for(const name of ['list_work','find_calendar_entries']) assert.ok(!missing.tools.some(t=>t.name===name));
  const call=(name,args)=>scope.call({name,arguments:args});
  assert.deepEqual(scope.tools.map(t=>t.name).sort(),['echo_find','echo_read','find_calendar_entries','list_work','mail_read','propose','working_file']);
  for (const name of ['calculate','read_app_guide','review_work_mail','__proto__']) await assert.rejects(call(name,{}));
  await assert.rejects(call('list_work',{query:'',role:'admin'}));
  await assert.rejects(call('propose',{action:'{"kind":"policy"}'}));
  const result=await call('list_work',{query:'Quote'});
  assert.deepEqual(JSON.parse(result.content[0].text).items,[{id:'one',title:'Quote',type:'card'}]);
  assert.doesNotMatch(JSON.stringify(await call('find_calendar_entries',{query:'2026'})),/private detail/);
  await assert.rejects(call('echo_read',{path:'Knowledge/Team.md'}),/revoked/);
  await assert.rejects(call('list_work',{query:''}),/revoked/);
});
