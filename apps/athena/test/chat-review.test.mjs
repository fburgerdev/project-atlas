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
  const records = [undefined,'personal','uncertain'].flatMap((replyContext,i) => ['user','contact'].map(author=>({
    ...message,id:author+i,author,replyContext,
  })));
  const owner = review(records);
  await owner.round();
  assert.deepEqual(owner.work().requests,[]);
  assert.deepEqual(trees.read('gtd').nodes.map(n=>n.state),['waiting']);
  await review([{...message, id:'arrival', text:'Delivered', author:'contact', replyContext:'personal',version:'r2'}]).round();
  assert.deepEqual(trees.read('gtd').nodes.map(n=>n.state),['resolved']);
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
