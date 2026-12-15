import test from 'node:test';
import assert from 'node:assert/strict';
import { readKnowledgeChanges } from '../lib/knowledge-echo.mjs';

const atlas = 'http://127.0.0.1:4700';
const from = 'a'.repeat(40);
const to = 'b'.repeat(40);
const changed = record => ({op:'add',record});
const answer = {id:'answer', kind:'clarification-answer', source:'hestia', author:'user',
  question:'Did it arrive?', text:'Yes', ts:44};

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
