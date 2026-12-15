import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from '../../chronos/server.mjs';
import {deliverDraft} from '../../hermes/lib/gmail-delivery.mjs';
import {parseMail,serializeMail} from '../server/mail.js';
import {chooseTime,previewTimes,meetingOptions} from '../server/meeting.js';
import * as chronos from '../server/chronos.js';

const draft={to:'other@example.org',subject:'Discuss proposal',replyToThreadId:'abc',
  slots:[10,11,12].map(h=>'2099-01-15T'+h+':00+01:00 2099-01-15T'+h+':30+01:00'),
  body:'I can meet on {{slot}}.'};
const prepare=info=>({thread:{id:'topic'},name:'Reply.md',version:1,info:{mail:structuredClone(info)},
  shown:parseMail(serializeMail(draft)),mail:parseMail(serializeMail(draft))});

test('one slot, one booking and one send across a lost booking response, uncertain delivery and restart',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'slots-'));
  const writes=[];
  const provider={connected:()=>true,write:async(id,patch,etag,create,request)=>{
    writes.push({id,patch,request});
    return {};
  }};
  const server=createServer({dataDir:dir,core:dir,provider,atlas:'off',serviceKey:'test'});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    await server.flushInspector();
    await rm(dir,{recursive:true,force:true});
    delete process.env.CHRONOS_URL;
    delete process.env.CHRONOS_SERVICE_KEY;
  });
  process.env.CHRONOS_URL='http://127.0.0.1:'+server.address().port;
  process.env.CHRONOS_SERVICE_KEY='test';
  await chronos.discover({});
  const info={},save=patch=>Object.assign(info,structuredClone(patch)),account='me@example.org';
  const [{start,end}]=meetingOptions(draft);
  const old=await previewTimes(prepare(info),account);
  await chronos.mutate({op:'create',requestId:'tentative',changes:{title:'Possible trip',start:start.replace('01-15','01-08'),end:end.replace('01-15','01-08'),kind:'landscape',recurrence:{frequency:'weekly'}}});
  await assert.rejects(chooseTime(prepare(info),old[0].key,account,{save}),/changed/);
  const choices=await previewTimes(prepare(info),account);
  assert.equal(choices.length,3);
  assert.deepEqual(choices[0].warnings,['Tentative overlap with Possible trip']);
  assert.deepEqual(choices[1].warnings,[]);
  assert.equal(info.booking,undefined);
  await assert.rejects(chooseTime(prepare(info),choices[0].key,'other',{save}),/changed/);
  await assert.rejects(chooseTime(prepare(info),null,account,{save}),/choose/);
  const lost={...chronos,mutate:async req=>{await chronos.mutate(req);throw Error('offline');}};
  await assert.rejects(chooseTime(prepare(info),choices[0].key,account,{save,calendar:lost}),/unconfirmed/);
  assert.equal(writes.length,2);
  await assert.rejects(chooseTime(prepare(info),choices[1].key,account,{save}),/already selected/);
  const edited=prepare(info);
  edited.mail.to='different@example.org';
  await assert.rejects(chooseTime(edited,choices[0].key,account,{save}),/already selected/);
  const attempt=async retry=>{
    const m=prepare(info);
    const booking=await chooseTime(m,choices[0].key,account,{save});
    assert.ok(booking.id);
    assert.equal(m.mail.body,choices[0].body);
    assert.ok(!m.mail.body.includes('{{slot}}'));
    return deliverDraft({mail:m.mail,version:1,account,previous:info.pendingDelivery,retry,
      saveDraft:async()=>({draftId:'draft'}),persist:pendingDelivery=>save({pendingDelivery}),
      request:async(url,init)=>{
        if(init?.method==='POST'){sends++; throw Error('lost');}
        return {messages:visible?[{id:'gmail-confirmation'}]:[]};
      }});
  };
  let sends=0,visible=false;
  await assert.rejects(attempt(),/duplicate/);
  assert.ok(info.booking.id && info.pendingDelivery);
  visible=true;
  assert.equal((await attempt()).messageId,'gmail-confirmation');
  assert.equal(sends,1);
  assert.equal((await chronos.entries()).length,2);
  assert.equal(writes.length,2);
  assert.ok(writes.every(w=>!w.request.guests && !w.request.meet));
  await chronos.mutate({op:'delete',requestId:'cancel',id:info.booking.id});
  await assert.rejects(attempt(),/could not be verified/);
  assert.equal(sends,1);
});

test('invalid or ambiguous time templates cannot be sent as ordinary mail',async()=>{
  for (const bad of [{slots:[]},{body:'Yes'},{replyToThreadId:''},{slots:['Monday afternoon']},
    {slots:['2099-01-15T12:00Z 2099-01-15T09:00Z']},{slots:['2099-01-15T09:00 2099-01-15T11:00']}]){
    assert.throws(()=>meetingOptions({...draft,...bad}));
  }
  assert.deepEqual(parseMail(serializeMail(draft)).slots,draft.slots);
});
