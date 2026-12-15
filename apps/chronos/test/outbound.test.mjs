import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {calendarService} from '../lib/service.mjs';
import {calendarPeer} from '../lib/owners.mjs';
import {googleProvider} from '../lib/google.mjs';
import {hash} from '../lib/calendar.mjs';
import {treeStore,workflowDirectory} from '../../athena/lib/tree.mjs';
import {workCalendar} from '../../athena/lib/calendar.mjs';
import {waitingServer} from '../../athena/lib/http.mjs';
import {collectEchoSources} from '../../mnemo/lib/echo-sources.mjs';

const dated={start:'2027-01-03',end:'2027-01-04',allDay:true,kind:'commitment',title:'Meeting'};
const now=()=>new Date('2026-12-13T10:00:00Z');
async function fixture(t) {
  const root=await mkdtemp(path.join(tmpdir(),'two-calendars-'));
  const services=[],servers=[];
  t.after(async()=>{
    // Assignment may still be saving after refresh returns. Drain it before
    // closing the peer servers and removing their shared fixture directory.
    try { await Promise.all(services.map(service=>service.drain())); }
    finally {
      await Promise.all(servers.map(server=>server.drain?.() ?? new Promise(resolve=>server.close(resolve))));
      await rm(root,{recursive:true,force:true,maxRetries:3});
    }
  });
  const dir=path.join(root,'apps/chronos'),home=path.join(root,'apps/athena');
  await mkdir(dir,{recursive:true});
  await mkdir(home,{recursive:true});
  const trees=treeStore(path.join(home,'trees'),workflowDirectory(home));
  const project=trees.apply('gtd',{op:'add',revision:0,type:'project',title:'Pilot'}).id;
  const calendar=workCalendar(home,trees,async (_,data)=>({choices:data.events.map(e=>({id:e.id,
    decision:e.title==='Client'?'work':e.title==='Dentist'?'private':'ask',target:project}))}));
  async function listen(server) {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    servers.push(server);
    return 'http://127.0.0.1:'+server.address().port;
  }
  const athena=await listen(waitingServer({calendar},trees));
  const atlas=await listen(http.createServer((req,res)=>res.end(JSON.stringify({apps:{athena}}))));
  let offline=false,lose=false;
  const peer=calendarPeer(atlas,async (op,url,init)=>{
    if (offline) throw Error('Disconnected');
    const result=await fetch(url,init);
    if (lose && op==='save-work') {lose=false; throw Error('Lost reply');}
    return result;
  });
  const calls=[];
  const provider={connected:()=>true,account:()=> 'fixture',write:async (...args)=>{calls.push(args);return {id:args[0]};}};
  const lookups=async()=>({athena:{enabled:true,nodes:[...trees.read('gtd').nodes,
    {id:'w',title:'Chase',state:'waiting',type:'waiting-for',details:{chaseBy:'2027-01-10'}}]}});
  const open=()=>{
    const service=calendarService({dir,core:dir,provider,peer,lookups,now});
    services.push(service);
    return service;
  };
  return {dir,root,calendar,project,trees,open,calls,provider,disconnect:b=>offline=b,lose:()=>lose=true};
}

test('migration removes only imported rows locally, routes both owners and never pulls or exports chases',async t=>{
  const {root,dir,calendar,project,open,calls}=await fixture(t);
  const old={...dated,id:'uuid',source:{google:'external'}};
  const seed={entries:[old,{...old,id:'google-'+hash('in').slice(0,32),source:{google:'in'}},
    {...dated,id:'p',project:'Pilot'}, {...dated,id:'c',title:'Client',kind:'landscape'},
    {...dated,id:'d',title:'Dentist'}, {...dated,id:'x',start:'2025-01-01',end:'2025-01-02'},
    {...dated,id:'y',start:'',end:'',when:'spring'}]};
  await writeFile(path.join(dir,'calendar.json'),JSON.stringify(seed));
  await writeFile(path.join(dir,'entries.json'),JSON.stringify({entries:[old]}));
  const service=open();
  await service.refresh();
  await service.reviewed();
  const rows=await service.entries(true);
  assert.equal(rows.length,6);
  assert.equal(rows.filter(e=>e.readOnly).length,1);
  assert.deepEqual(calendar.read().entries.map(e=>e.id).sort(),['c','p']);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir,'calendar.json'))).entries.map(e=>e.id),['d','x','y']);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir,'calendar-before-outbound.json'))).calendar,seed);
  assert.equal(calls.length,3);
  assert.equal(calls.filter(c=>c[1].tentative).length,1);
  assert.ok(calls.every(c=>c[3] && !c[4].guests));
  const keys=rows.filter(e=>e.reviewKey).map(e=>e.reviewKey);
  assert.equal(keys.length,2);
  const expectedEvents=Object.fromEntries(rows.filter(r=>r.reviewKey).map(r=>[r.reviewKey,r.reviewRevision]));
  await assert.rejects(service.assign({keys,target:project,expectedEvents:{...expectedEvents,[keys[0]]:'stale'}}),/changed/);
  await assert.rejects(service.assign({keys,target:project,expectedEvents,expectedTarget:{title:'Different'}}),/Destination changed/);
  assert.deepEqual(await service.assign({keys,target:project,expectedEvents}),{assigned:2});
  await assert.rejects(service.assign({keys,target:null}),/changed/);
  const restarted=open();
  await restarted.refresh();
  assert.equal(calls.length,3);
  assert.equal((await restarted.entries()).filter(e=>e.owner==='athena').length,4);
  const echo=await collectEchoSources({dataRoot:root});
  assert.equal(echo.ownerRecords.filter(e=>e.kind==='calendar-entry').length,5);
});

test('a lost cross-device commit is idempotent and an unavailable owner cannot imply cancellation',async t=>{
  const {calendar,project,open,lose,disconnect,calls}=await fixture(t);
  lose();
  const req={op:'create',requestId:'verified',changes:{...dated,assignments:{athena:project}}};
  await assert.rejects(open().mutate(req),/Lost reply/);
  assert.equal(calendar.read().entries.length,1);
  const restored=open();
  assert.equal((await restored.mutate(req)).replayed,true);
  await restored.refresh();
  assert.equal(calls.length,1);
  disconnect(true);
  await assert.rejects(restored.refresh(),/Disconnected/);
  assert.equal(calls.length,1);
  disconnect(false);
  const [event]=await restored.entries();
  await restored.mutate({op:'update',id:event.id,requestId:'rename',changes:{title:'Later'}});
  assert.equal(calls[1][0],calls[0][0]);
  assert.equal(calls[1][3],false);
  await restored.mutate({op:'delete',requestId:'cancel',id:event.id});
  assert.equal(calls[2][1],null);
  assert.equal(calendar.read().entries.length,0);
});

test('tentative Google copy remains available and missing invitation receipt blocks automatic resends',async t=>{
  const calls=[];
  const google=googleProvider(async (url,init)=>{calls.push(init);return Response.json({});},async()=>'test');
  await google.write('id',{title:'Possible',tentative:true},null,true,{outbound:true});
  const body=JSON.parse(calls[0].body);
  assert.equal(body.status,'tentative');
  assert.equal(body.transparency,'transparent');
  assert.equal(body.attendees,undefined);
  const {provider,open}=await fixture(t);
  let attempts=0;
  provider.write=async()=>{attempts++;throw Error('delivery uncertain');};
  const req={op:'create',google:true,guests:['guest@example.test'],requestId:'invite',changes:dated};
  await assert.rejects(open().mutate(req),/uncertain/);
  const restarted=open();
  await restarted.refresh();
  await restarted.drain();
  assert.equal((await open().mutate(req)).conflict.fields[0],'delivery');
  assert.equal(attempts,1);
});

test('series retain the last real occurrence when revised and never replay a request',async t=>{
  const {open,calls}=await fixture(t);
  const service=open();
  const first=await service.mutate({op:'create',requestId:'A',changes:{...dated,start:'2026-11-30',end:'2026-12-01',
    recurrence:{frequency:'weekly',except:['2026-12-07']}}});
  assert.equal((await service.entries())[0].start,'2026-12-14');
  const req={op:'update',requestId:'B',id:first.id,changes:{start:'2026-12-15',end:'2026-12-16',recurrence:{frequency:'monthly'}}};
  const next=await service.mutate(req);
  assert.notEqual(first.id,next.id);
  assert.equal(next.entry.seriesId,first.id);
  assert.equal((await open().mutate(req)).id,next.id);
  const past=(await service.entries()).find(e=>e.id===first.id);
  assert.equal(past.lastOccurrence,'2026-11-30');
  assert.match(calls[1][1].recurrence[0],/UNTIL=20261130/);
  assert.equal(calls.length,3);
});

test('Berlin wall times cross the clock change, skip exceptions and invalid month days',async()=>{
  const {instances}=await import('../lib/series.mjs');
  const event={start:'2026-03-22T09:00:00+01:00',end:'2026-03-22T10:00:00+01:00',recurrence:{frequency:'weekly'}};
  assert.equal(instances(event,Date.parse('2026-03-24')).future[0].start,'2026-03-29T07:00:00.000Z');
  const monthly={allDay:true,start:'2026-01-31',end:'2026-02-01',recurrence:{frequency:'monthly'}};
  assert.equal(instances(monthly,Date.parse('2026-02-04')).future[0].start,'2026-03-31');
});

test('review can attach an event directly to a cause',async t=>{
  const {trees,dir,open,calendar}=await fixture(t);
  const add=(type,title,parent)=>trees.apply('gtd',{op:'add',revision:trees.read('gtd').revision,type,title,parent}).id;
  const target=add('cause','Animal welfare',add('horizon-40000','Vision',null));
  await writeFile(path.join(dir,'calendar.json'),JSON.stringify({entries:[{...dated,id:'visit',ownership:'review'}]}));
  const service=open();
  const [{reviewKey}]=await service.entries();
  await service.assign({keys:[reviewKey],target});
  assert.equal(calendar.read().entries[0].assignments.athena,target);
});

test('independent work events stay in Chronos on a review decision and restart',async t=>{
  const {dir,open,calendar}=await fixture(t);
  await writeFile(path.join(dir,'calendar.json'),JSON.stringify({entries:[{...dated,id:'unlinked',ownership:'review'}]}));
  const service=open();
  const [{reviewKey}]=await service.entries();
  await service.assign({keys:[reviewKey],target:null,calendar:'work'});
  const [event]=await open().entries();
  assert.equal(event.ownership,'work');
  assert.equal(event.owner,'chronos');
  assert.equal(calendar.read().entries.length,0);
});
