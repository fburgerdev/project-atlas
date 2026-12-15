import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {guidedReview} from '../../agent-guide.mjs';
import {treeStore} from '../lib/tree.mjs';
import {gtdOwner} from '../lib/gtd-owner.mjs';
import {hermesWaiting} from '../lib/hermes-waiting.mjs';
import {professionalDigest} from '../../hermes/lib/feed.mjs';

const quote='Please review the contract by Friday.';
const task={outcome:'task',title:'Review contract',quote,due:'2026-12-18',reason:'The supplier asked for a review.'};

async function fixture(t,{wait=false}={}) {
  const dir=mkdtempSync(path.join(tmpdir(),'atlas-incoming-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(path.join(dir,'GTD'));
  mkdirSync(path.join(dir,'Agent'));
  const guide=text=>writeFileSync(path.join(dir,'GTD','AGENT.md'),text);
  guide('Check for a signature');
  const trees=treeStore(dir), read=()=>trees.read('gtd');
  const item={id:'gmail-demo-m1',provider:'gmail',account:'demo',source:'mail',conversationId:'thread',messageIds:['m1'],
    replyContext:'professional',date:15,subject:'Contract',category:'reply'};
  const state={time:10,allowed:true,calls:[],text:'Attached. '+quote,decision:task};
  async function fetcher({pathname,searchParams:q}) {
    if(pathname==='/api/mail/waiting') return Response.json([]);
    if(pathname==='/api/mail/changes') {

      return Response.json({fetchedAt:state.time,gmailFetchedAt:state.time,gmailRead:{allowed:state.allowed,account:'demo'},
        changes:state.time>=20 && state.allowed ? [{item,changedAt:state.time,type:'added'}]:[]});
    }
    assert.equal(pathname,'/api/mail/evidence');
    assert.equal(q.get('account'),'demo');
    if(!state.allowed) return new Response(null,{status:403});
    return Response.json({provider:'gmail',account:'demo',messageId:'m1',conversationId:'thread',date:15,text:state.text});
  }
  function owner(){
    const pollHermes=hermesWaiting({trees,endpoint:'https://fixture.invalid',now:()=>state.time,fetcher,model:guidedReview('athena',dir,async(prompt,input)=>{
      state.calls.push(prompt);
      if(state.revoke) state.allowed=false;
      if(input.rows) return [{rowId:'w',outcome:'fulfilled',reason:'Signed contract arrived'}];
      return state.decision;
    })});
    return gtdOwner({trees,pollHermes,boundary:async()=>'base',changes:async cursor=>state.answer && cursor!=='answered' ? {cursor:'answered',records:[state.answer]} : {cursor,records:[]},
      assess:async ({request})=>({outcome:'apply',reason:'The requested deadline was corrected',
        commands:[{...request.commands[0],due:'2026-12-21'}]}),
      importGraph:async()=>({nodes:wait?[{id:'w',title:'Contract',type:'waiting-for',parent:null,
        details:{person:'Supplier',waitingOn:'Signed contract'}}]:[]})});
  }
  await owner().round();
  state.time=20;
  const digest=()=>professionalDigest([{...item,threadId:'thread',messageId:'m1'}],()=>state.allowed);
  return {state,trees,read,owner,item,guide,digest,dir};
}

test('manual and scheduled checks share one task, one current digest and one delivery across restart',async t=>{
  const {state,read,owner,item,trees,guide,digest,dir}=await fixture(t,{wait:true});
  guide('Review every contract');
  const service=owner();
  writeFileSync(path.join(dir,'Agent','AGENT.md'),'Current app rules');
  await Promise.all([service.reviewMail(),service.round()]);
  assert.equal(state.calls.length,2);
  assert.ok(state.calls.every(prompt=>prompt.includes('Review every contract') && prompt.includes('Current app rules')));
  assert.equal(read().nodes.find(n=>n.id==='w').state,'resolved');
  assert.equal(digest().length,1);
  assert.equal(service.work().requests.length,0);
  const action=read().nodes.find(n=>n.type==='next-action');
  assert.equal(action.details.mailRequest,digest()[0].identity);
  assert.equal(read().nodes.find(n=>n.id==='w').details.mailDelivery,digest()[0].identity);
  assert.equal(action.details.due,task.due);
  trees.apply('gtd',{op:'rename',revision:read().revision,id:action.id,title:'Review Monday'});
  const due=day=>trees.apply('gtd',{op:'due',revision:read().revision,id:action.id,day});
  assert.throws(()=>due('2026-02-31'),/Invalid due date/);
  due('2026-12-21');
  item.summary='Reclassified';
  state.time++;
  await owner().reviewMail();
  assert.equal(read().nodes.find(n=>n.id===action.id).title,'Review Monday');
  assert.equal(read().nodes.find(n=>n.id===action.id).details.due,'2026-12-21');
  assert.equal(read().nodes.length,2);
  assert.equal(state.calls.length,2);
  state.allowed=false;
  assert.deepEqual(digest(),[]);
});

test('clear request without a wait is actionable, a revoked read cannot commit or advance progress',async t=>{
  const {state,read,owner}=await fixture(t);
  state.revoke=true;
  await assert.rejects(owner().round(),/403/);
  assert.equal(read().hermes.gmail.demo,10);
  assert.equal(read().nodes.length,0);
  state.revoke=false;
  state.allowed=true;
  await owner().round();
  assert.equal(read().nodes[0].title,task.title);
  assert.equal(read().nodes[0].details.due,task.due);
  assert.equal(read().hermes.gmail.demo,20);
});

test('a questionable new request leaves the confirmed delivery intact',async t=>{
  const {state,owner,read}=await fixture(t,{wait:true});
  state.decision={...task,outcome:'clarify'};
  const service=owner();
  await service.round();
  assert.equal(read().nodes[0].state,'resolved');
  assert.equal(read().nodes.length,1);
  assert.match(service.work().requests[0].question,/Review contract/);
});

test('quoted, personal, uncertain or credential mail never creates a new task',async t=>{
  for(const kind of ['quoted','personal','uncertain','code']){
    const {state,owner,item,read,digest}=await fixture(t);
    if(kind==='quoted') state.text='> '+quote;
    else if(kind==='code') item.category='code';
    else item.replyContext=kind;
    await owner().reviewMail();
    assert.equal(read().nodes.length,0);
    assert.deepEqual(state.calls,[]);
    if(kind!=='quoted') assert.deepEqual(digest(),[]);
  }
});

test('unverified request cannot edit the tree and will be retried',async t=>{
  const {state,owner,read}=await fixture(t);
  state.decision={...task,quote:'made up'};
  await assert.rejects(owner().round(),/Invalid professional request/);
  assert.equal(read().nodes.length,0);
  assert.equal(read().hermes.gmail.demo,10);
});

test('a follow-up belongs to the project of the resolved wait and releases an automatic pause',async t=>{
  const {trees,read,owner,state}=await fixture(t,{wait:true});
  const edit=command=>trees.apply('gtd',{revision:read().revision,...command});
  const project=edit({op:'add',type:'project',title:'Supplier contract'}).id;
  edit({op:'move',id:'w',parent:project});
  state.time=11;
  await owner().round();
  assert.equal(read().nodes.find(n=>n.id===project).state,'paused');
  state.time=20;
  await owner().round();
  assert.equal(read().nodes.find(n=>n.type==='next-action').parent,project);
  assert.equal(read().nodes.find(n=>n.id===project).state,'active');
});

test('an inbox answer corrects a proposed deadline and replay cannot add another task',async t=>{
  const {state,read,owner,item}=await fixture(t);
  state.decision={...task,outcome:'clarify'};
  await owner().round();
  const [question]=owner().work().requests;
  state.answer={source:'hestia',kind:'clarification-answer',id:'hestia:thread:answer',threadId:'thread',version:'1',
    author:'user',text:'Yes, due Monday',choice:'text',clarificationId:question.id,clarificationSource:'athena'};
  await owner().round();
  item.summary='New summary';
  state.time++;
  await owner().round();
  assert.deepEqual(owner().work().requests,[]);
  assert.equal(read().nodes.length,1);
  assert.equal(read().nodes[0].details.due,'2026-12-21');
});

test('changing the workspace guide mid-review rejects the stale answer',async t=>{
  const {dir}=await fixture(t);
  const file=path.join(dir,'Agent','AGENT.md');
  writeFileSync(file,'Propose changes');
  const review=guidedReview('athena',dir,async prompt=>{
    writeFileSync(file,'Wait for confirmation');
    return prompt;
  });
  await assert.rejects(review('Check work'),/AGENT.md changed/);
  assert.match(await review('Check work'),/Wait for confirmation/);
});
