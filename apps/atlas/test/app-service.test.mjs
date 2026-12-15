import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { appRelays, forwardToWorker } from '../app-relay.mjs';

async function server(t, handle) {
  const instance = http.createServer(handle).listen(0,'127.0.0.1');
  await once(instance,'listening');
  t.after(() => new Promise(done => { instance.close(done); instance.closeAllConnections(); }));
  return instance;
}

test('the paired service contract checks both ends and keeps browser requests forwarded', async t => {
  const calls = [];
  const worker = await server(t,async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({path:req.url,headers:req.headers,body:Buffer.concat(chunks).toString()});
    res.end('received');
  });
  const receiver = await server(t,(req,res) => forwardToWorker(req,res,{port:worker.address().port,login:'example@test.invalid'}));
  const destination = 'http://127.0.0.1:'+receiver.address().port;
  const relays = appRelays({owner:()=>'hub',request:(_,options)=>fetch(destination,options)});
  t.after(()=>relays.close());
  const local = await server(t,()=>{});
  const port = local.address().port;
  await new Promise(done=>local.close(done));
  const url = 'http://127.0.0.1:'+port;
  await relays.set('athena',port);
  const post = (path,extra={}) => fetch(url+path,{method:'POST',
    headers:{'X-Atlas-Client':'hestia','Content-Type':'application/json',...extra},body:'{"example":true}'});
  for (const path of ['/api/dashboard/refresh','/api/mail/review','/api/instructions','/api/next-actions/wake','/api/next-actions/defer']) {
    assert.equal((await post(path)).status,200);
    const call = calls.at(-1);
    assert.equal(call.path,path);
    assert.equal(call.body,'{"example":true}');
    for (const name of ['x-atlas-client','x-atlas-service-client','authorization','tailscale-user-login','forwarded'])
      assert.equal(call.headers[name],undefined);
  }
  for (const headers of [{Origin:url},{'sec-fetch-site':'same-origin'},{'X-Atlas-Client':'chronos'},
    {'Content-Type':'text/plain'},{Cookie:'local=private'},{'X-Atlas-Athena':'private'}])
    assert.equal((await post('/api/instructions',headers)).status,403);
  for (const path of ['/api/trees/gtd','/api/instructions?other','/api/echo/export'])
    assert.equal((await post(path)).status,403);
  // A malformed envelope reaching the authenticated receiver is still denied.
  const direct = (path,app='athena') => fetch(destination,{method:'POST',headers:{
    'x-atlas-method':'POST','x-atlas-service':app,'x-atlas-browser':'0','x-atlas-service-client':'hestia',
    'x-atlas-path':Buffer.from(path).toString('base64url'),'content-type':'application/json'}});
  assert.equal((await direct('/api/trees/gtd')).status,403);
  assert.equal((await direct('/api/instructions','hermes')).status,403);
  assert.equal((await direct('/api/scan','ktesios')).status,200);
  assert.equal((await direct('/api/refresh','deadalus')).status,200);
  assert.equal((await direct('/api/scan','deadalus')).status,403);
  assert.equal(calls.length,7);
  const fromChronos={'X-Atlas-Client':'chronos'};
  assert.equal((await fetch(url+'/api/calendar',{headers:fromChronos})).status,200);
  for (const route of ['/api/calendar','/api/calendar/classify']) {
    assert.equal((await post(route,fromChronos)).status,200);
    assert.equal(calls.at(-1).headers.forwarded,undefined);
    assert.equal((await post(route,{...fromChronos,Origin:url})).status,403);
    assert.equal((await post(route)).status,403);
  }
  assert.equal((await fetch(url+'/api/trees/gtd',{headers:{'x-atlas-service-client':'chronos'}})).status,200);
  assert.equal(calls.at(-1).headers.forwarded,'for=unknown');
});

test('offline app homepage links to its own Atlas instance, leaving API failures alone',async t=>{
  let peer='hub';
  const relays=appRelays({owner:()=>peer,atlasPort:()=>17400,appId:name=>name==='hestia'?'dot':null,request:async()=>{
    if (peer==='worker') return new Response('App maintenance',{status:503,headers:{'x-atlas-worker-response':'1'}});
    throw Error('private connection details');
  }});
  t.after(()=>relays.close());
  const local=await server(t,()=>{});
  const port=local.address().port;
  await new Promise(done=>local.close(done));
  await relays.set('hestia',port);
  const base='http://127.0.0.1:'+port;
  const html={headers:{accept:'text/html'}};
  for (const [owner,status] of [[null,503],['hub',502]]) {
    peer=owner;
    const page=await fetch(base,html);
    assert.equal(page.status,status);
    const text=await page.text();
    assert.match(text,/Can’t reach Hestia/);
    assert.ok(text.includes('http://127.0.0.1:17400/#app/dot'));
    assert.doesNotMatch(text,/private connection details/);
    assert.equal(await (await fetch(base+'/api/health',html)).text(),'App route unavailable');
    assert.equal(await (await fetch(base)).text(),'App route unavailable');
  }
  peer='worker';
  assert.equal(await (await fetch(base,html)).text(),'App maintenance');
});
