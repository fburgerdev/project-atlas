import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {treeStore} from '../lib/tree.mjs';
import {hermesWaiting} from '../lib/hermes-waiting.mjs';
import {gtdOwner} from '../lib/gtd-owner.mjs';
import {waitingServer} from '../lib/http.mjs';

function fixture(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'athena-waits-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const trees=treeStore(dir);
  const db={time:100,changes:[],answers:[],seen:[]};
  const read=()=>trees.read('gtd');
  const put=(id,text,date=++db.time,type='added')=>{
    const item={id,provider:'gmail',account:'demo',source:'mail',date,messageIds:[id],conversationId:id,summary:text};
    db.changes.push({type,changedAt:++db.time,item});
  };
  const remove=id=>db.changes.push({type:'removed',provider:'gmail',account:'demo',changedAt:++db.time,id});
  const answer=(q,choice,text=choice)=>db.answers.push({id:'answer'+db.answers.length,source:'hestia',
    author:'user',kind:'clarification-answer',version:'1',ts:++db.time,clarificationSource:'athena',clarificationId:q.id,choice,text});
  async function fetcher({pathname,searchParams}) {
    if(pathname==='/api/mail/changes') return Response.json({changes:db.changes,fetchedAt:db.time,
      gmailFetchedAt:db.time,gmailRead:{allowed:true,account:'demo'}});
    if(pathname==='/api/mail/waiting') return Response.json([]);
    if(pathname.startsWith('/api/discovery/') || pathname==='/api/note') return new Response(null,{status:404});
    if(pathname==='/api/search') return Response.json({results:[]});
    assert.equal(pathname,'/api/mail/evidence');
    if(db.fail) throw Error('offline');
    const id=searchParams.get('messageId');
    const message=db.changes.findLast(c=>c.item?.id===id).item;
    return Response.json({provider:'gmail',account:'demo',conversationId:id,messageId:id,text:message.summary,date:message.date});
  }
  const open=()=>gtdOwner({trees,boundary:async()=>'0',importGraph:async()=>({nodes:[
    {type:'waiting-for',id:'w',title:'Signed contract',parent:null,details:{person:'Robin',waitingOn:'Signed contract'}},
    {type:'waiting-for',id:'trigger',title:'Deadline',parent:null,details:{trigger:'January'}},
  ]}),changes:async cursor=>({cursor:String(db.answers.length),records:db.answers.slice(+cursor)}),
    assess:async ({record,request})=>{
      assert.match(request.question,/unsigned|signature/);
      if(db.invalid) return {outcome:'invalid',reason:'Unknown'};
      return record.text==='uncertain'?{outcome:'clarify',question:'Should I wait for a signature?',reason:'Unsigned copy'}:
      {outcome:'keep',reason:'Wait for the signature'};
    },context:async()=>[],
    pollHermes:hermesWaiting({trees,now:()=>db.time,endpoint:'https://fixture.invalid',fetcher,model:async (_,data)=>{
      assert.deepEqual(data.rows.map(row=>row.id),['w']);
      if(!data.priorAssessment) db.seen.push(data.messages[0].messageId);
      const text=data.messages[0].text;
      return [{rowId:'w',outcome:{promise:'keep',partial:'clarify',signed:'fulfilled'}[text],
        reason:text,question:'Does the unsigned copy suffice?'}];
    }})});
  return {db,trees,read,put,remove,answer,open};
}

test('live owner respects baseline, latest edit, removal, late arrival, restart and supersession',async t=>{
  const {db,read,put,remove,open,answer}=fixture(t);
  put('historical','signed',40);
  await open().round();
  put('historical','signed',40,'updated');
  put('late','signed',60);
  put('a','signed');
  put('a','promise',110,'updated');
  put('removed','signed');
  remove('removed');
  await open().round();
  assert.deepEqual(db.seen,['a']);
  put('a','partial',110,'updated');
  await open().round();
  const [question]=open().work().requests;
  assert.match(question.question,/unsigned/);
  await open().round();
  assert.deepEqual(open().work().requests,[question]);
  put('b','signed');
  db.fail=true;
  await assert.rejects(open().round(),/offline/);
  db.fail=false;
  await open().round();
  assert.deepEqual(open().work().requests,[]);
  answer(question,'keep');
  remove('b');
  await open().round();
  assert.equal(read().nodes.find(n=>n.id==='w').state,'resolved');
  assert.equal(read().nodes.find(n=>n.id==='trigger').state,'waiting');
});

test('a follow-up survives restart, and stale answers cannot close renamed work',async t=>{
  const {read,trees,put,answer,open}=fixture(t);
  await open().round();
  put('a','partial');
  await open().round();
  const [original]=open().work().requests;
  answer(original,'text','uncertain');
  await open().round();
  const [followup]=open().work().requests;
  assert.notEqual(followup.id,original.id);
  trees.apply('gtd',{op:'rename',revision:read().revision,id:'w',title:'Signed revised contract'});
  assert.deepEqual(open().work().requests,[]);
  answer(followup,'fulfilled');
  await open().round();
  assert.equal(read().nodes.find(n=>n.id==='w').state,'waiting');
});

test('removal withdraws an open question, keep preserves a wait, and legacy receipts cannot mutate it',async t=>{
  const {put,remove,open,answer,read,trees}=fixture(t);
  const owner=open();
  await owner.round();
  put('a','partial');
  await owner.round();
  const [prior]=owner.work().requests;
  remove('a');
  await owner.round();
  assert.deepEqual(owner.work().requests,[]);
  answer(prior,'fulfilled');
  put('b','partial');
  await owner.round();
  const [next]=owner.work().requests;
  answer(next,'keep');
  await owner.round();
  assert.deepEqual(owner.work().requests,[]);
  const server=waitingServer(owner,trees);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.drain());
  const base='http://127.0.0.1:'+server.address().port;
  const receipt=await fetch(base+'/api/waiting/applied',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({id:prior.id,result:'removed'})});
  assert.equal(receipt.status,409);
  assert.equal(read().nodes.find(n=>n.id==='w').state,'waiting');
  put('c','signed');
  await owner.round();
  assert.equal(read().nodes.find(n=>n.id==='w').state,'resolved');
});

test('free text is interpreted against the original question and invalid results cannot close a wait',async t=>{
  const {db,put,open,answer,read}=fixture(t);
  await open().round();
  put('a','partial');
  await open().round();
  const [original]=open().work().requests;
  answer(original,'text','Still need a signature');
  db.invalid=true;
  await open().round();
  const [retry]=open().work().requests;
  assert.equal(retry.question,original.question);
  assert.match(retry.reason,/Nothing changed/);
  assert.equal(read().nodes.find(n=>n.id==='w').state,'waiting');
  db.invalid=false;
  answer(retry,'text','Still need a signature');
  await open().round();
  assert.deepEqual(open().work().requests,[]);
  assert.equal(read().nodes.find(n=>n.id==='w').state,'waiting');
});
