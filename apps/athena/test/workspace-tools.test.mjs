import test from 'node:test';
import assert from 'node:assert/strict';
import {workspaceTools,workTools} from '../../workspace-tools.mjs';
import {withReviewTools} from '../lib/echo-client.mjs';

const data={record:{source:'hestia',id:'r',version:'1',kind:'turn',author:'user',text:'Check the quote'},
  nodes:[{title:'Quote',id:'q',parent:null,state:'active',type:'next-action',details:{due:'2026-12-21',mailRequest:'hidden'}}]};
const lookup=(name,args={query:'quote'})=>({outcome:'tool',name,arguments:args});

test('scheduled reviews and interactive calls share schemas and authorized work results',async()=>{
  const interactive=workspaceTools(workTools({work:()=>data.nodes}));
  const results=await interactive.call('list_work',{query:'quote'});
  assert.doesNotMatch(JSON.stringify(results),/hidden/);
  const assess=withReviewTools(async ({tools,toolResults})=>{
    if(!toolResults.length) {
      assert.deepEqual(tools.find(t=>t.name==='list_work'),interactive.tools[0]);
      assert.ok(!tools.some(t=>t.name==='review_work_mail'));
      return lookup('list_work');
    }
    assert.deepEqual(JSON.parse(toolResults[0].result),results);
    if(toolResults.length===1) return lookup('search_knowledge');
    assert.deepEqual(tools,[]);
    assert.deepEqual(JSON.parse(toolResults[1].result),['Approved']);
    return {outcome:'keep',reason:'Already handled'};
  },{context:async(record,q)=>{assert.equal(record,data.record);assert.equal(q,'quote');return ['Approved'];}});
  assert.equal((await assess(data)).outcome,'keep');
});

test('a correspondent gets no tools, and a review cannot escalate or loop forever',async()=>{
  const result=await withReviewTools(input=>input,{})({record:{source:'whatsapp',author:'contact'}});
  assert.equal(result.tools,undefined);
  for(const flag of ['automated','generated','deleted']) {
    const skipped=await withReviewTools(input=>input,{})({record:{...data.record,[flag]:true}});
    assert.equal(skipped.tools,undefined);
  }
  for(const tool of [lookup('propose'),lookup('review_work_mail'),lookup('list_work',{query:'x',owner:'admin'}),
    lookup('list_work',{query:1}),lookup('list_work',{query:'x'.repeat(201)}),
    {...lookup('list_work'),commands:[]},lookup('list_work')]) {
    let count=0;
    await assert.rejects(withReviewTools(async()=>{count++;return tool;},{})(data),/tool/i);
    assert.ok(count<=3);
  }
  const abort=new AbortController();
  const assess=withReviewTools(async()=>lookup('search_knowledge'),{context:async()=>{
    abort.abort(Error('drained'));return ['hidden'];
  }},abort.signal);
  await assert.rejects(assess(data),/drained/);
});

test('calendar reads include tentative and loose dates but omit guests and private notes',async()=>{
  const scope=workspaceTools(workTools({calendar:()=>[
    {id:'one',title:'Conference',kind:'landscape',start:'2026-12-17',notes:'private'},
    {id:'two',title:'Meeting',kind:'commitment',when:'early spring',guests:['private']},
  ]}));
  const read=query=>scope.call('find_calendar_entries',{query});
  assert.equal((await read('2026')).items[0].tentative,true);
  assert.equal((await read('spring')).items[0].tentative,false);
  assert.doesNotMatch(JSON.stringify(await read('')),/private/);
});

test('bad review requests are invalid commands while a missing source remains retryable',async()=>{
  const {CommandError}=await import('../lib/tree.mjs');
  const review=withReviewTools(async()=>lookup('search_knowledge'),{context:async()=>{throw Error('offline');}});
  await assert.rejects(review(data),err=>!(err instanceof CommandError) && err.message==='offline');
  await assert.rejects(withReviewTools(async()=>lookup('list_work',{user:'x'}),{})(data),CommandError);
  await assert.rejects(withReviewTools(async()=>lookup('propose'),{})(data),CommandError);
});
