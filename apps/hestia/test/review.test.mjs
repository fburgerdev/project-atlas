import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from '../server/config.js';
import * as store from '../server/store.js';
import { committedRecords } from '../server/echo.js';
import { reconcile } from '../server/clarifications.js';
import { opening, reviewServer } from '../server/review.js';
import { initHermes } from '../server/hermes.js';
import { inbox } from '../server/suggestions.js';
import { buildPolicy } from '../server/policy.js';
import { suggestedContacts, reviewBatch, decideContacts } from '../../hermes/lib/contact-review.mjs';

const config = {athena:{url:'http://athena.test'}};
function turn(thread, prompt) {
  store.updateThread(thread.id,{state:'working'});
  if (prompt !== opening) store.appendMessage(thread.id,{role:'user',text:prompt});
  const server = reviewServer(thread,config,prompt);
  return async (name,input={})=>{
    const policy = buildPolicy({mode:'thread',cwd:DATA_DIR,artifactsDir:DATA_DIR});
    assert.equal((await policy('mcp__review__'+name,input)).behavior,'allow');
    const result = await server.tools.find(t=>t.name===name).handler(input);
    if(result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
}

test('existing Athena questions open as chat, reject stale replies and export one attributed answer',async t=>{
  const q = {id:'q',question:'Has Sam delivered?',waitingOn:'Signed agreement',reason:'A draft arrived'};
  store.createThread({kind:'card',title:q.question,card:{...q,type:'clarification',source:'athena'}});
  store.loadThreads();
  const [thread] = store.listThreads();
  assert.equal(thread.kind,'clarification');
  t.mock.method(globalThis,'fetch',async()=>Response.json({requests:[q]}));
  const open = turn(thread,opening);
  await assert.rejects(open('athena_question',{id:'other'}),/Could not confirm/);
  assert.equal((await open('athena_question')).waitingOn,'Signed agreement');
  await assert.rejects(open('answer_athena',{choice:'fulfilled'}),/Wait/);
  const review = turn(thread,'Mark it fulfilled');
  await assert.rejects(review('answer_athena',{choice:'fulfilled',id:'other'}),/unrecognized/i);
  assert.equal(thread.card.answer,undefined);
  q.reason = 'Wrong attachment';
  await assert.rejects(review('answer_athena',{choice:'fulfilled'}),/changed/);
  await review('athena_question');
  const next = turn(thread,'Keep waiting');
  assert.equal((await next('answer_athena',{choice:'keep'})).saved,true);
  assert.deepEqual(committedRecords().filter(r=>r.threadId===thread.id).map(r=>[r.kind,r.text]),[['clarification-answer','keep']]);
});

test('Hermes conversation can delegate, recover a lost response and correct one sender without replaying prior decisions',async()=>{
  process.env.ATLAS_GMAIL_ACCESS_DIR=DATA_DIR;
  await writeFile(path.join(DATA_DIR,'hestia.key'),'key');
  const account='original';
  const entry=email=>({date:Date.now(),participants:[{email}],receipt:{file:'Conversations/Gmail/a'}});
  const data={gmailHistory:{original:{messages:{a:entry('a@example.org'),b:entry('b@example.org')}}}};
  let lost=true;
  const owner={data,save(){}};
  initHermes({}, {fetch:async(url,options)=>{
    if(url.endsWith('/api/gmail-access')) return Response.json({accounts:[{account,grants:[
      {app:'hestia',action:'read',allowed:true},{app:'hermes',action:'inbox-sync',allowed:true}]}]});
    if(url.includes('/api/mail/changes')) return Response.json({gmailRead:{account,allowed:true}});
    if(!options.body) return Response.json({rows:suggestedContacts(data,{},[],account)});
    const input=JSON.parse(options.body);
    const rows=reviewBatch(data,{},Object.values(data.approvedContacts || {}),account,input.batch);
    if(input.review) return Response.json({rows});
    decideContacts(owner,rows,input,Date.now(),account);
    if(lost){lost=false;throw Error('offline');}
    return Response.json({ok:true});
  }});
  await inbox.refresh('contacts');
  const thread=store.listThreads().find(t=>t.kind==='suggestion');
  const open=turn(thread,opening);
  await assert.rejects(open('hermes_contacts',{account:'other'}),/Could not confirm/);
  const items=(await open('hermes_contacts')).map(({id})=>({id,revision:0}));
  const apply={items,decision:'work'};
  await assert.rejects(open('decide_contacts',apply),/Wait/);
  store.appendMessage(thread.id,{role:'user',text:'Declined',answers:[{confirm:true,answer:'no'}]});
  const declined=reviewServer(thread,config,'Declined').tools.find(t=>t.name==='decide_contacts');
  assert.equal((await declined.handler(apply)).isError,true);
  assert.equal(data.approvedContacts,undefined);
  const delegate=turn(thread,'You decide for this batch');
  await assert.rejects(delegate('decide_contacts',apply),/not reachable/);
  await inbox.refresh('contacts');
  assert.deepEqual((await delegate('hermes_contacts')).map(r=>r.previous),['work','work']);
  const correct=turn(thread,'Make the first personal instead');
  const id=items[0].id;
  await correct('decide_contacts',{items:[{id,revision:1}],decision:'personal'});
  await assert.rejects(delegate('decide_contacts',apply),/changed/);
  assert.equal(data.approvedContacts[id].classification,'personal');
  assert.equal(data.approvedContacts[items[1].id].classification,'work');
  assert.deepEqual(reviewBatch(data,{},[],account,'other'),[]);
  assert.deepEqual(reviewBatch(data,{},[],'other',thread.id),[]);
  const later=turn(thread,'Ask me again about the first in 30 days');
  await later('decide_contacts',{items:[{id,revision:2}],decision:'later'});
  assert.equal(data.approvedContacts[id],undefined);
  assert.ok(data.contactLater[id]>Date.now());
  assert.equal((await later('hermes_contacts')).find(row=>row.id===id).previous,'later');
  assert.doesNotMatch(JSON.stringify(thread),/@example/);
});
