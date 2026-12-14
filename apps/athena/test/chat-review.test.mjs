import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { treeStore } from '../lib/tree.mjs';
import { gtdOwner } from '../lib/gtd-owner.mjs';
import { hermesWaiting } from '../lib/hermes-waiting.mjs';
import { whatsAppEchoId } from '../../hermes/lib/chats.mjs';
import { createHash } from 'node:crypto';

const message = {id:'whatsapp:one', source:'whatsapp', kind:'message', author:'user', text:'Please send the offer', version:'r1'};
const createWait = () => ({outcome:'apply',reason:'Sent request',commands:[
  {op:'add',type:'waiting-for',title:'Robin — quote',person:'Robin',waitingOn:'Quote'}
]});

function setup(t, overrides = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'athena-chat-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const trees = treeStore(dir);
  const review = (records = []) => gtdOwner({
    trees, boundary:async()=>'base', importGraph:async()=>({nodes:[]}),
    changes:async from=>({cursor:records[0]?.version || from, records:records[0]?.version === from ? [] : records}),
    assess:createWait, ...overrides,
  });
  return {trees, review};
}

test('private or unclassified WhatsApp stays quiet, including when a wait is open', async t => {
  const {trees,review} = setup(t, {assess:async ({record})=>{
    if (record.text === 'Delivered') return {outcome:'apply',reason:'Direct delivery',commands:[{op:'transition',id:'w',state:'resolved'}]};
    return {outcome:'clarify',question:'Should I reply?',reason:'Maybe'};
  },importGraph:async()=>({nodes:[{id:'w',type:'waiting-for',parent:null,title:'Delivery'}]})});
  const records = [undefined,'personal','uncertain','professional'].flatMap((replyContext,i) => ['user','contact'].map(author=>({
    ...message,id:author+i,author,replyContext,...(replyContext === 'professional' && {category:'personal'}),
  })));
  const owner = review(records);
  await owner.round();
  assert.deepEqual(owner.work().requests,[]);
  assert.deepEqual(trees.read('gtd').nodes.map(n=>n.state),['waiting']);
  await review([{...message, id:'arrival', text:'Delivered', author:'contact', replyContext:'personal',version:'r2'}]).round();
  assert.deepEqual(trees.read('gtd').nodes.map(n=>n.state),['resolved']);
});

test('a later delivery in a baseline chat retries with only the messages newer than each wait', async t => {
  const wait = id => ({id,type:'waiting-for',parent:null,title:id,details:{person:'Robin',waitingOn:id}});
  const {trees,review} = setup(t, {importGraph:async()=>({nodes:[wait('early')]})});
  await review().ready();
  let time=10, fail=true;
  const assessments=[];
  const open = () => hermesWaiting({trees, endpoint:'https://fixture.invalid',now:()=>time,
    fetcher:async url=>{
      if (url.pathname === '/api/mail/waiting') return Response.json([]);
      if (url.pathname === '/api/mail/changes') {
        const since=Number(url.searchParams.get('since'));
        const item={id:'wa:first',source:'whatsapp',category:'personal',replyContext:'professional',
          date:time===30?28:5,conversationId:'chat',messageIds:time===30?['first','last','middle']:['first']};
        return Response.json({changes:time>since?[{type:since?'updated':'added',item,changedAt:time}]:[],
          fetchedAt:time,gmailFetchedAt:0,gmailRead:{allowed:false}});
      }
      assert.equal(url.pathname,'/api/mail/evidence');
      const messageId=url.searchParams.get('messageId');
      if (fail && messageId==='middle') return Response.json({},{status:404});
      return Response.json({messageId,provider:'whatsapp',conversationId:'chat',text:messageId,date:{first:5,last:28,middle:15}[messageId]});
    },model:async (_,data)=>{
      assert.equal(data.rows.length,1);
      const rowId=data.rows[0].id;
      assessments.push([rowId,data.messages.map(m=>m.text)]);
      return [{rowId,outcome:rowId==='early'?'fulfilled':'clarify',question:'Which version?',reason:'Delivery check'}];
    }});
  await open()();
  time=20;
  trees.transaction('gtd',tree=>{tree.nodes.push({...wait('late'),state:'waiting'});return {};});
  await open()();
  time=30;
  await assert.rejects(open()(),/HTTP 404/);
  assert.equal(trees.read('gtd').hermes.since,20);
  fail=false;
  await open()();
  await open()();
  assert.deepEqual(assessments,[['early',['last','middle']],['late',['last']]]);
  assert.deepEqual(trees.read('gtd').nodes.map(n=>n.state),['resolved','waiting']);
  assert.deepEqual(review().work().requests,[]);
  assert.equal(trees.read('gtd').hermes.since,30);
});

for (const first of ['Hermes','Echo']) {
  test(first + ' first, only exact reviewed incoming deliveries are reused without private questions', async t => {
    let time=10, hermesCalls=0, echoCalls=0;
    const wait = {id:'w',type:'waiting-for',parent:null,title:'Quote',details:{person:'Robin',waitingOn:'Quote'}};
    const {trees,review} = setup(t, {importGraph:async()=>({nodes:[wait]}),assess:async ()=>{
      echoCalls++;
      return {outcome:'clarify',question:'Should I reply?',reason:'Maybe'};
    }});
    await review().ready();
    const poll=hermesWaiting({trees,endpoint:'https://fixture.invalid',now:()=>time,
      fetcher:async url=>{
        if (url.pathname==='/api/mail/waiting') return Response.json([]);
        if (url.pathname==='/api/mail/changes') {
          const item={id:'wa',source:'whatsapp',date:20,conversationId:'chat',messageIds:['msg']};
          return Response.json({changes:time===30?[{type:'added',item,changedAt:30}]:[],
            fetchedAt:time,gmailFetchedAt:0,gmailRead:{allowed:false}});
        }
        assert.equal(url.pathname,'/api/mail/evidence');
        return Response.json({provider:'whatsapp',conversationId:'chat',messageId:'msg',date:20,from:'Robin',text:'Checking'});
      },model:async ()=>{
        hermesCalls++;
        return [{rowId:'w',outcome:'keep',reason:'No delivery'}];
      }});
    await poll();
    time=30;
    const record = {...message,author:'contact',sender:'Robin',text:'Checking',ts:20,
      id:whatsAppEchoId({chat:'chat',id:'msg'}),conversationId:createHash('sha256').update('chat').digest('hex').slice(0,20)};
    if (first==='Hermes') await poll();
    await review([record]).round();
    if (first==='Echo') await poll();
    assert.equal(hermesCalls,1); // Echo never preempts the authoritative original.
    assert.equal(echoCalls,first==='Hermes'?0:1);
    const evidence = Object.values(trees.read('gtd').echo.evidence);
    assert.equal(evidence.length,2);
    assert.doesNotMatch(JSON.stringify(evidence),/Checking/);
    if (first==='Hermes') assert.match(evidence.at(-1).reason,/reviewed via Hermes/);
    const changes=[{text:'Edited'},{sender:'Someone'},{ts:21},{id:'other'},{conversationId:'other'}];
    for (const [i,change] of changes.entries()) {
      const before=echoCalls;
      await review([{...record,...change,version:'edit'+i}]).round();
      assert.equal(echoCalls,before+1);
    }
    assert.deepEqual(review().work().requests,[]);
    const before=echoCalls;
    await review([{...record,ts:10,version:'stale'}]).round();
    assert.equal(echoCalls,before);
    assert.equal(trees.read('gtd').nodes[0].state,'waiting');
    trees.transaction('gtd',tree=>{
      tree.nodes.push({...wait,id:'extra',state:'waiting',details:{person:'Jo',waitingOn:'Report'}});
      return {};
    });
    // The added row predates the message but was absent from the first review.
    // Simulate restoring that older row with its original observation.
    const row = {id:'extra',person:'Jo',waitingOn:'Report'};
    trees.transaction('gtd',tree=>{
      tree.hermes.observed[createHash('sha256').update(JSON.stringify([row])).digest('hex')]=15;
      return {};
    });
    await review([{...record,version:'expanded'}]).round();
    assert.equal(echoCalls,before+1);
    assert.deepEqual(review().work().requests,[]);
  });
}

test('Hermes diagnostic is separate from Echo and does not expose upstream data', async t => {
  let denied=true;
  const {review}=setup(t,{pollHermes:async()=>{
    if (denied) throw Error('Hermes waiting returned HTTP 403 private details');
    return {gmailAllowed:false};
  }});
  const owner=review();
  await assert.rejects(owner.round(), error=>{
    assert.equal(error.checks[0].status,'Last check succeeded');
    assert.equal(error.checks[1].status,'Check failed');
    assert.match(error.checks[1].help,/denied access/);
    assert.doesNotMatch(JSON.stringify(error.checks),/private details/);
    return true;
  });
  denied=false;
  const checks=await owner.round();
  assert.match(checks[1].help,/Gmail withheld/);
});

for (const first of ['Hermes','Echo']) {
  test(first + ' first, then the same WhatsApp request via the other path after resolution leaves one wait', async t => {
    const {trees,review} = setup(t);
    await review().ready();
    const receipts = [];
    const event = {id:'offer',kind:'asked',state:'open',source:'whatsapp',replyContext:'professional',
      echoIds:[message.id], ref:'wa:offer', person:'Robin',waitingOn:'Final offer',section:'Sales'};
    const hermes = hermesWaiting({trees,endpoint:'https://fixture.invalid',fetcher:async(url,options)=>{
      if (url.pathname === '/api/mail/changes') return Response.json({changes:[],fetchedAt:1,gmailFetchedAt:0});
      if (url.pathname === '/api/mail/waiting') return Response.json([event]);
      assert.equal(url.pathname,'/api/mail/waiting/offer/done');
      receipts.push(JSON.parse(options.body).result);
      return Response.json({ok:true});
    }});
    const echo = () => review([{...message,replyContext:'professional'}]).round();
    await (first === 'Echo' ? echo() : hermes());
    const {revision,nodes} = trees.read('gtd');
    assert.equal(nodes.length,1);
    trees.apply('gtd',{op:'transition',id:nodes[0].id,state:'resolved',revision});
    await (first === 'Echo' ? hermes() : echo());
    assert.deepEqual(receipts,[first==='Echo'?'exists':'added']);
    assert.deepEqual(trees.read('gtd').nodes.map(n=>n.state),['resolved']);
  });
}

test('a failed delivery answer retains the original commitment and a corrected confirmation resolves only that wait',async t=>{
  const {trees,review} = setup(t,{importGraph:async()=>({nodes:[
    {id:'w',type:'waiting-for',parent:null,title:'Signed quote'},
    {id:'other',type:'waiting-for',parent:null,title:'Invoice'},
  ]})});
  await review().ready();
  trees.transaction('gtd',tree=>{
    tree.echo.requests.old={id:'old',rowId:'w',person:'Robin',waitingOn:'Signed quote',
      question:'Has Robin returned the signed quote?',reason:'The attachment looks unsigned.'};
    tree.waitReopenedAt={w:100};
    return {};
  });
  const reply={id:'hestia:t:answer',source:'hestia',kind:'clarification-answer',author:'user',threadId:'t',
    text:'fulfilled',choice:'fulfilled',clarificationId:'old',clarificationSource:'athena',ts:90,version:'r1'};
  const owner=review([reply]);
  await owner.round();
  const [q]=owner.work().requests;
  assert.equal(q.question,'Has Robin returned the signed quote?');
  assert.match(q.reason,/Nothing changed.*unsigned/);
  assert.equal(q.person,'Robin');
  assert.equal(q.waitingOn,'Signed quote');
  await review([{...reply,id:'hestia:u:answer',threadId:'u',ts:110,version:'r2',clarificationId:q.id}]).round();
  assert.deepEqual(trees.read('gtd').nodes.map(n=>n.state),['resolved','waiting']);
});
