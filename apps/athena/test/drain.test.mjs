import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { treeStore } from '../lib/tree.mjs';
import { gtdOwner } from '../lib/gtd-owner.mjs';
import { hermesWaiting } from '../lib/hermes-waiting.mjs';

async function setup(t) {
  const dir = mkdtempSync(path.join(tmpdir(),'athena-drain-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const trees = treeStore(path.join(dir,'trees'));
  await gtdOwner({trees,boundary:async()=>'base',importGraph:async()=>({nodes:[
    {id:'w',type:'waiting-for',title:'Offer',parent:null,details:{person:'Sam',waitingOn:'Offer'}},
  ]})}).ready();
  return {dir,trees};
}

const turns = ['one','two'].map(id=>({id,source:'hestia',kind:'turn',author:'user',text:'Task '+id,version:'head'}));

test('draining mid-page keeps the Echo target and resumes only uncommitted turns',async t=>{
  const {trees} = await setup(t);
  const stop = new AbortController();
  const seen = [];
  const options = {trees,changes:async()=>({cursor:'head',records:turns}),assess:async({record})=>{
    seen.push(record.id);
    stop.abort(Error('draining'));
    return {outcome:'keep',reason:'No action'};
  }};
  await assert.rejects(gtdOwner({...options,stop:stop.signal}).round(),/draining/);
  const {echo} = trees.read('gtd');
  assert.equal(echo.cursor,'base');
  assert.equal(echo.pending.to,'head');
  assert.deepEqual(seen,['one']);
  await gtdOwner(options).round();
  assert.deepEqual(seen,['one','two']);
  assert.equal(trees.read('gtd').echo.cursor,'head');
});

test('draining mid-feed saves the completed Hermes decision without checkpointing the rest',async t=>{
  const {trees} = await setup(t);
  const stop = new AbortController();
  const seen = [];
  let time = 1;
  const options = {trees,endpoint:'https://fixture.invalid',now:()=>1,fetcher:async url=>{
    if (url.pathname==='/api/mail/waiting') return Response.json([]);
    if (url.pathname==='/api/mail/changes') return Response.json({fetchedAt:time,gmailFetchedAt:0,
      changes:time===1 ? [] : ['first','second'].map(id=>({changedAt:2,type:'added',
        item:{source:'whatsapp',id,conversationId:'chat',date:2,messageIds:[id]}}))});
    const messageId = url.searchParams.get('messageId');
    return Response.json({provider:'whatsapp',conversationId:'chat',messageId,date:2,text:'Hello'});
  },model:async(_,data)=>{
    seen.push(data.messages[0].messageId);
    stop.abort(Error('draining'));
    return [{rowId:'w',outcome:'keep',reason:'Unrelated'}];
  }};
  const poll = hermesWaiting({...options,stop:stop.signal});
  await poll();
  time=2;
  await assert.rejects(poll(),/draining/);
  assert.equal(trees.read('gtd').hermes.since,1);
  assert.deepEqual(seen,['first']);
  await hermesWaiting(options)();
  assert.deepEqual(seen,['first','second']);
  assert.equal(trees.read('gtd').hermes.since,2);
});

test('real IPC drain finishes cleanly without starting a fetched backlog', {timeout:15000},async t=>{
  const {dir,trees} = await setup(t);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const peer = createServer(async(req,res)=>{
    const url = new URL(req.url,'http://fixture');
    const send = data=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(data));
    if (url.pathname==='/api/echo/revision') return send({revision:'head'});
    if (url.pathname==='/api/echo/diff') {
      entered.resolve();
      await release.promise;
      return send({from:'base',to:'head',changes:turns.map(record=>({op:'add',record:{...record,codingThread:true}}))});
    }
    if (url.pathname==='/api/mail/changes') return send({changes:[],fetchedAt:1,gmailFetchedAt:0});
    if (url.pathname==='/api/mail/waiting') return send([]);
    res.writeHead(404).end();
  });
  peer.listen(0,'127.0.0.1');
  await once(peer,'listening');
  const base='http://127.0.0.1:'+peer.address().port;
  const child=fork(new URL('../server.mjs',import.meta.url),[],{silent:true,env:{
    ...process.env,PORT:'0',ATHENA_DATA:dir,ATHENA_WORKFLOWS:'',ATHENA_INTERVAL_MINUTES:'3',
    ATLAS_URL:base,HERMES_URL:base,ATLAS_GMAIL_ACCESS_DIR:dir,ATHENA_CODEX_BIN:'invalid-fixture-command',
  }});
  t.after(()=>{release.resolve();child.kill();peer.closeAllConnections();peer.close();});
  const exit=once(child,'exit');
  const messages=[];
  child.on('message',m=>messages.push(m.atlas));
  await entered.promise;
  child.send({atlas:'drain'});
  await delay(250);
  release.resolve();
  assert.deepEqual(await exit,[0,null]);
  assert.deepEqual(messages,['ready','drained']);
  const {echo} = trees.read('gtd');
  assert.equal(echo.cursor,'base');
  assert.deepEqual(echo.evidence,{});
});
