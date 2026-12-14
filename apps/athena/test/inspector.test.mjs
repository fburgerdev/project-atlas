import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createInspector} from '../../../packages/lib-ui/inspector-server.mjs';
import {assertOperationCoverage} from '../../../packages/lib-ui/inspector-coverage.mjs';
import {catalog,dataChildren,observedFetch} from '../lib/inspector.mjs';
import {waitingServer} from '../lib/http.mjs';
import {treeStore} from '../lib/tree.mjs';

test('local handlers, peer requests and directed catalog coverage',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'athena-inspector-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const trees=treeStore(path.join(directory,'trees'));
  const service={reviewMail:async()=>({entries:[]}),calendar:{read:()=>({entries:[]}),save:()=>({}),classify:()=>({})},instruct:async()=>({revision:1}),work:async()=>({requests:[],resolutions:[]}), applied:async()=>true, ready:async()=>{},round:async()=>{},actions:()=>({actions:[]}),act:()=>({id:'id'})};
  const dashboard={read:async()=>({}),refresh:async()=>({})};
  const inspector=createInspector({directory,catalog,children:p=>dataChildren(trees,service,p)});
  const server=waitingServer(service,trees,dashboard,inspector);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.drain());
  const base='http://127.0.0.1:'+server.address().port;
  for (const route of ["/","/?view=app","/dashboard"]) {
    const page = await (await fetch(base + route)).text();
    assert.match(page, /Hierarchy/);
    assert.ok(page.includes('<script defer src="/packages/lib-ui/view-switch.js"></script>'));
  }
  assert.match(await (await fetch(base + '/inspector')).text(), /id="inspector"/);
  const incoming=[
    ['atlas','GET','/api/health'],['client','GET','/api/dashboard'],['client','POST','/api/dashboard/refresh'],
    ['chronos','GET','/api/calendar'],['chronos','POST','/api/calendar'],['chronos','POST','/api/calendar/classify'],
    ['chronos','GET','/api/trees'],['chronos','GET','/api/trees/:workflow'],['client','POST','/api/trees/:workflow'],
    ['hestia','POST','/api/mail/review'],['hestia','POST','/api/instructions'],['hestia','GET','/api/waiting/work'],['hestia','POST','/api/waiting/applied'],['hestia','GET','/api/next-actions'],['hestia','POST','/api/next-actions/wake'],
    ['hestia','POST','/api/next-actions/defer'],['atlas','POST','/api/echo/wake'],
  ];
  const outgoing=[
    ['atlas','/api/athena/context','POST'],['atlas','/api/discovery/:name'],
    ['hermes','/api/mail/changes'],['hermes','/api/mail/evidence'],['hermes','/api/mail/waiting'],['hermes','/api/mail/waiting/:id/done','POST'],
    ['mnemo','/api/note'],['mnemo','/api/list'],['mnemo','/api/search'],['atlas','/api/echo/revision'],['atlas','/api/echo/diff'],
  ];
  assertOperationCoverage(catalog,[...incoming.map(([from,method,route])=>({from,to:'athena',method,route})),
    ...outgoing.map(([to,route,method='GET'])=>({from:'athena',to,method,route})),
    {from:'athena',to:'codex',method:'CALL',route:'codex exec'}]);
  for(const [,method,route] of incoming) {
    const body=method==='POST'?JSON.stringify({revision:0,op:'add',type:'project',title:'Private project'}):undefined;
    const r=await fetch(base+route.replace(':workflow','gtd'),{method,body,headers:{'content-type':'application/json'}});
    assert.equal(r.status,200,route);
  }
  for(const [,route,method='GET'] of outgoing) await observedFetch(inspector,async()=>new Response(null,{status:502}))(base+route.replace(':id','event')+'?q=private',{method});
  await inspector.outgoing('assess',async()=>({outcome:'keep'}));
  const get=async route=>(await fetch(base+'/api/inspector/'+route)).json();
  assert.match((await get('data?parent=workflow/gtd')).nodes[0].title,/Private project/);
  assert.equal((await fetch(base+'/api/trees/unknown')).status,404);
  assert.deepEqual((await get('exchanges?operation=tree')).rows.map(r=>r.status),[404,200]);
  assert.equal((await fetch(base+'/api/inspector/data',{headers:{origin:'https://remote.test'}})).status,403);
  const rows=(await get('exchanges')).rows;
  assert.equal(new Set(rows.map(r=>r.operation)).size,catalog.operations.length);
  assert.doesNotMatch(JSON.stringify(rows),/private/i);
  assert.deepEqual(await createInspector({catalog,directory}).exchanges(),rows);
});
