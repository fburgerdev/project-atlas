import test from 'node:test';
import assert from 'node:assert/strict';
import {deliverDraft} from '../lib/gmail-delivery.mjs';

function fixture() {
  const state={saved:[],queries:[],sends:0};
  const run=(opts={})=>deliverDraft({
    mail:{to:'test@example.invalid',body:'Hi',draftId:'existing',attachments:[{name:'a',data:Buffer.from('1')}]},
    account:'a',version:3,previous:state.receipt,
    saveDraft:async mail=>{state.saved.push(mail);return {draftId:'draft'};},
    persist:async receipt=>{state.receipt=structuredClone(receipt);},
    request:async (route,options)=>{
      if(route==='/drafts/send') {
        assert.equal(options.body.id,'draft');
        assert.equal(state.receipt.attempts.at(-1)+'@atlas.invalid',state.saved.at(-1).messageId);
        state.sends++;
        if(!state.confirm) throw Error('Disconnected');
        return {id:'sent',threadId:'conversation'};
      }
      const q=new URL(route,'https://example.invalid').searchParams.get('q');
      state.queries.push(q);
      return {messages:state.found && q==='in:sent rfc822msgid:'+state.found ? [{id:'sent',threadId:'conversation'}]:[]};
    },...opts,
  });
  return {state,run};
}

test('lost acknowledgement checks Sent and returns the confirmed message on restart',async()=>{
  const {state,run}=fixture();
  await assert.rejects(run(),error=>error.retryToken===state.receipt.token);
  assert.equal(state.saved[0].draftId,'existing');
  assert.deepEqual(state.queries,['in:sent rfc822msgid:'+state.saved[0].messageId]);
  state.found=state.saved[0].messageId;
  assert.deepEqual(await run({retry:state.receipt.token}),{messageId:'sent',threadId:'conversation'});
  assert.equal(state.sends,1);
});

test('retry requires explicit confirmation bound to current payload and latest failed attempt',async()=>{
  const {state,run}=fixture();
  await assert.rejects(run(),/duplicate/);
  const retry=state.receipt.token;
  await assert.rejects(run(),/duplicate/);
  for(const opts of [{account:'b'},{version:4},{mail:{to:'test@example.invalid',body:'Hi',attachments:[{name:'a',data:Buffer.from('2')}]}}])
    await assert.rejects(run({...opts,retry}),/changed/);
  assert.equal(state.sends,1);
  await assert.rejects(run({retry}),/duplicate/);
  assert.equal(state.saved[1].draftId,undefined);
  await assert.rejects(run({retry}),/duplicate/);
  assert.equal(state.sends,2);
  assert.equal(state.receipt.attempts.length,2);
  state.found=state.saved[0].messageId;
  assert.equal((await run()).messageId,'sent');
  assert.equal(state.sends,2);
});

test('persistence failure prevents dispatch and distinct approved sends can contain identical text',async()=>{
  const {state,run}=fixture();
  await assert.rejects(run({persist:async()=>{throw Error('offline');}}),/offline/);
  assert.equal(state.sends,0);
  state.confirm=true;
  await run();
  await run({previous:null});
  assert.equal(state.sends,2);
  assert.notEqual(state.saved[1].messageId,state.saved[2].messageId);
});
