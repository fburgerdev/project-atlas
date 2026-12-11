import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { treeStore } from '../lib/tree.mjs';
import { gtdOwner } from '../lib/gtd-owner.mjs';
import { waitingServer } from '../lib/http.mjs';
import { echoClient } from '../lib/echo-client.mjs';

test('outgoing request and edited delivery consume different versions of the same stable identity',async t => {
  const dir = mkdtempSync(path.join(tmpdir(),'athena-waits-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const trees = treeStore(dir);
  let head = 'r1', modelCalls = 0;
  const changes = {
    base:[{id:'m1',version:'1',text:'Please send the offer',role:'florian'}],
    r1:[{id:'m2',version:'1',text:'I will send it',role:'contact'}],
    r2:[{id:'m2',version:'2',text:'Here is the signed offer',role:'contact'}]
  };
  const client = echoClient({atlas:'atlas',mnemo:'mnemo',get:async (peer,route) => {
    assert.equal(peer,'atlas');
    if (route === '/api/echo/tree') return {sha:'base'};
    const url = new URL(route,'http://local');
    assert.equal(url.pathname,'/api/echo/changes');
    return {cursor:head,records:changes[url.searchParams.get('since')].map(r=>({...r,kind:'message',source:'outlook'}))};
  },model:async (_,data) => {
    modelCalls++;
    const {record,nodes,prior} = data;
    if (record.id === 'm1') return {outcome:'apply',reason:'Explicit sent request',commands:[
      {op:'add',type:'waiting-for',title:'Robin — signed offer',person:'Robin',waitingOn:'Signed offer',chaseBy:'2026-12-21'}
    ]};
    if (record.version === '1') return {outcome:'keep',reason:'Promise of future delivery'};
    assert.equal(prior[0].outcome,'keep');
    return {outcome:'apply',reason:'Delivery confirmed',commands:[{op:'transition',id:nodes[0].id,state:'resolved'}]};
  }});
  const owner = gtdOwner({trees,...client,importGraph:async()=>({nodes:[]})});
  await owner.round();
  assert.equal(trees.read('gtd').nodes[0].details.chaseBy,'2026-12-21');
  head = 'r2';
  await owner.round();
  assert.equal(trees.read('gtd').nodes[0].state,'waiting');
  head = 'r3';
  await owner.round();
  assert.equal(trees.read('gtd').nodes[0].state,'resolved');
  assert.equal(modelCalls,3);
});

test('import, publication wake, restart, clarification and a concurrent manual edit', async t => {
  const dir = mkdtempSync(path.join(tmpdir(),'athena-owner-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const trees = treeStore(dir);
  trees.apply('gtd',{op:'add',revision:0,type:'project',title:'Existing'});
  const wait = {id:'w',title:'Signed offer',type:'waiting-for',state:'waiting',parent:null};
  const source = {source:'whatsapp',id:'c/m',version:'1',kind:'message',role:'contact',text:'Here is the offer.'};
  const context = [];
  let seeds = 0, calls = 0, fail = true;
  const options = { trees, boundary:async () => 'base', importGraph:async () => { seeds++; return {nodes:[wait]}; },
    changes:async cursor => cursor === 'base' ? {cursor:'r1',records:[
      {...source,role:'assistant'},{...source,source:'projection'},source,
      {...source,id:'m2',text:'Another incoming message.'}
    ]} : {cursor,records:[]},
    context:async (_,q) => {context.push(q);return [];},
    assess:async data => {
      calls++;
      if (data.record.id === 'm2') {
        if (fail) throw Error('offline model');
        return {outcome:'keep',reason:'No new information'};
      }
      if (calls === 1) trees.apply('gtd',{revision:trees.read('gtd').revision,op:'rename',id:'w',title:'Signed offer with appendix'});
      return {outcome:'clarify',question:'Has the appendix arrived?',reason:'Only the offer is mentioned'};
    } };
  let owner = gtdOwner(options);
  await Promise.all([owner.ready(),owner.ready()]);
  assert.equal(trees.read('gtd').nodes.length,2);
  await assert.rejects(owner.round(),/offline model/);
  assert.equal(trees.read('gtd').echo.cursor,'base');
  const question = owner.work().requests[0];
  assert.ok(question.id);
  assert.equal(context.length,2);
  owner = gtdOwner(options);
  fail = false;
  const replay = owner.round();
  assert.equal(owner.round(),replay);
  await replay;
  assert.equal(seeds,1);
  assert.equal(owner.work().requests[0].id,question.id);
  assert.equal(Object.keys(trees.read('gtd').echo.evidence).length,2);
  const answer = {source:'hestia',id:'reply',version:'1',kind:'answer',owner:'athena',answerId:question.id};
  owner = gtdOwner({...options, changes:async () => ({cursor:'r2',records:[{...answer,owner:'other'},answer]}),
    assess:async ({request}) => {
      assert.equal(request.id,question.id);
      return {outcome:'apply',reason:'Confirmed arrival',commands:[{op:'transition',id:'w',state:'resolved'}]};
    }});
  const server = waitingServer(owner,trees);
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => server.drain());
  const base = 'http://127.0.0.1:'+server.address().port;
  const post = (route,data) => fetch(base+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  assert.equal((await post('/api/echo/wake',{})).status,200);
  const graph = await (await fetch(base+'/api/trees/gtd')).json();
  assert.equal(graph.nodes.find(n=>n.id==='w').state,'resolved');
  assert.equal(graph.echo,undefined);
  assert.deepEqual(owner.work(),{requests:[],resolutions:[]});
  const input = {threadId:'t',project:'Existing',text:'Call supplier'};
  const {id} = await (await post('/api/next-actions/defer',input)).json();
  assert.equal((await (await post('/api/next-actions/defer',input)).json()).id,id);
  assert.deepEqual((await (await fetch(base+'/api/next-actions')).json()).actions.map(n=>n.id),[id]);
  assert.equal((await post('/api/next-actions/wake',{threadId:'t2',id})).status,200);
  assert.equal((await post('/api/next-actions/wake',{threadId:'t3',id})).status,409);
  assert.deepEqual(owner.actions().actions,[]);
});
