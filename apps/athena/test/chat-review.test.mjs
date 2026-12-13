import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { treeStore } from '../lib/tree.mjs';
import { gtdOwner } from '../lib/gtd-owner.mjs';
import { hermesWaiting } from '../lib/hermes-waiting.mjs';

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
