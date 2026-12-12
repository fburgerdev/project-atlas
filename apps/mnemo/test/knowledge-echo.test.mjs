import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { readKnowledgeChanges } from '../lib/knowledge-echo.mjs';
import { scheduleKnowledge } from '../lib/knowledge.mjs';

const atlas = 'http://127.0.0.1:4700';
const from = 'a'.repeat(40);
const to = 'b'.repeat(40);
const changed = record => ({op:'add',record});
const answer = {id:'answer', kind:'clarification-answer', source:'hestia', author:'user',
  question:'Did it arrive?', text:'Yes', ts:44};

test('scheduled review checks for Echo-only work on the active owner and respects the interval', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'mnemo-schedule-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  t.mock.timers.enable({apis:['setInterval']});
  let active = false;
  let calls = 0;
  const stop = scheduleKnowledge({directory, enabled:()=>active, log:assert.fail, extraction:{
    extractionStatus:()=>({waiting:0,notes:false,cards:0,mail:false}),
    requestExtraction:async()=>{ calls++; },
  }});
  t.after(stop);
  const poll = async () => {
    t.mock.timers.tick(30_000);
    await new Promise(resolve=>setImmediate(resolve));
  };
  await poll();
  assert.equal(calls,0);
  active = true;
  await poll();
  assert.equal(calls,1);
  await poll();
  assert.equal(calls,1);
});

test('review adopts a baseline, pins a target through interrupted pages and skips generated or duplicate inputs', async () => {
  const calls = [];
  let head = from;
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, 'error');
    calls.push(url.pathname);
    if (url.pathname === '/api/echo/revision') return Response.json({revision:head});
    assert.equal(url.searchParams.get('audience'),'mnemo');
    assert.equal(url.searchParams.get('from'),from);
    assert.equal(url.searchParams.get('to'),to);
    const page = url.searchParams.get('cursor') === '0' ? {
      changes:[changed(answer),changed({...answer,author:'assistant'}),changed({...answer,generated:true}),
        changed({...answer,kind:'turn'}),changed({id:'note',source:'mnemo',kind:'projection'}),
        changed({id:'secret',source:'gmail',kind:'message',text:'OMIT'})], nextCursor:6,
    } : {changes:[{op:'delete',record:answer}],nextCursor:null};
    return Response.json({from,to,...page});
  };
  const read = state => readKnowledgeChanges(atlas,state,{fetcher});
  const baseline = await read();
  assert.equal(baseline.baseline,true);
  assert.deepEqual(baseline.next,{revision:from});
  assert.deepEqual((await read(baseline.next)).records,[]);
  head = to;
  const first = await read(baseline.next);
  assert.deepEqual(first.next,{revision:from,to,cursor:6});
  assert.deepEqual(first.records,[{id:'answer',kind:answer.kind,source:'hestia',author:'user',question:answer.question,answer:'Yes',ts:44}]);
  head = 'c'.repeat(40);
  const resumed = await read(JSON.parse(JSON.stringify(first.next)));
  assert.deepEqual(calls.slice(-2),['/api/echo/diff','/api/echo/diff']);
  assert.deepEqual(resumed,{next:{revision:to},records:[]});
});

test('unexpected boundaries, broken pagination and outages leave the knowledge checkpoint untouched', async () => {
  const state = Object.freeze({revision:from,to,cursor:32});
  const page = {from,to,changes:[],nextCursor:null};
  for (const broken of [{...page,to:from},{...page,nextCursor:32},{...page,nextCursor:undefined},{...page,changes:[{op:'edit'}]}]) {
    await assert.rejects(readKnowledgeChanges(atlas,state,{fetcher:async () => Response.json(broken)}),/Echo/);
  }
  await assert.rejects(readKnowledgeChanges(atlas,state,{fetcher:async()=>new Response('private',{status:503})}),/Echo HTTP 503/);
  assert.equal(await readKnowledgeChanges('off',state,{fetcher:assert.fail}),undefined);
});
