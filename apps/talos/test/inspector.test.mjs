import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer as httpServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createServer} from '../server.mjs';
import {catalog} from '../inspector.mjs';
import {assertOperationCoverage} from '../../../packages/lib-ui/inspector-coverage.mjs';

process.env.TALOS_LEGACY_EXECUTION = '1';

test('every service boundary has a map link and captures only its matching exchanges',async t=>{
  const routes = [
    ['GET','/api/talos/plans'],['POST','/api/talos/policy'],
    ...['confirm','resume','verify','answer','delete','waive','merge'].map(action=>['POST','/api/talos/plans/:id/'+action]),
  ];
  assertOperationCoverage(catalog,[
    {from:'atlas',to:'talos',method:'GET',route:'/api/health'},
    {from:'client',to:'talos',method:'GET',route:'/conversation'},
    ...routes.flatMap(([method,route])=>[['client','talos'],['talos','hestia']].map(([from,to])=>({from,to,method,route}))),
  ]);
  async function listen(server) {
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    t.after(()=>server.close());
    return 'http://127.0.0.1:'+server.address().port;
  }
  const directory = await mkdtemp(path.join(os.tmpdir(),'talos-history-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const hestia = await listen(httpServer((req,res)=>res.writeHead(409).end('{"error":"private detail"}')));
  const url = await listen(createServer({directory,hestia}));
  for (const [method,route] of routes) {
    const response = await fetch(url+route.replace(':id','sample-id'),{method,headers:{'Content-Type':'application/json'},
      body:method==='POST'?'{"answer":"private detail"}':undefined});
    assert.equal(response.status,409);
    for (const op of catalog.operations.filter(o=>o.route===route)) {
      const {rows} = await (await fetch(url+'/api/inspector/exchanges?operation='+op.id)).json();
      assert.deepEqual(rows.map(r=>[r.operation,r.status]),[[op.id,409]]);
      assert.ok(!JSON.stringify(rows).includes('private detail'));
    }
  }
  assert.equal((await fetch(url+'/api/inspector/data?parent=repositories')).status,503);
  assert.equal((await fetch(url+'/api/inspector/catalog',{headers:{'x-forwarded-host':'private'}})).status,403);
  const restored = await listen(createServer({directory,hestia}));
  const {rows} = await (await fetch(restored+'/api/inspector/exchanges?operation=forward-plans')).json();
  assert.equal(rows.length,2);
});
