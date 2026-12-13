import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {historyStart,importPage,publishedMail,progress} from '../lib/correspondence.mjs';
import {reader} from '../../mnemo/lib/echo-sources/io.mjs';
import {collectEchoSources} from '../../mnemo/lib/echo-sources.mjs';

test('inbound and sent originals start at Berlin midnight, survive an interruption and link from contact history',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'correspondence-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'apps/hermes');
  await fs.mkdir(root,{recursive:true});
  const records={early:{date:historyStart-1},a:{date:historyStart},b:{date:historyStart+1,sent:true},c:{date:historyStart+2}};
  const base={root,provider:'Gmail',account:'me@example.org',records,save:()=>{}};
  const calls=[];
  const read=async id=>{
    calls.push(id);
    return {id,subject:'Hello ../x',from:'Sender <s@example.org>',to:'Reader <r@example.org>',
      text:id==='c'?'-----BEGIN PRIVATE KEY-----':'Full original '+id};
  };
  await assert.rejects(importPage({...base,read:id=>id==='b'?Promise.reject(Error('offline')):read(id)}),/offline/);
  assert.match(records.a.receipt.file,/^Conversations\/Gmail\/me@example.org\/2026\/2026-09-01 00-00 /);
  await assert.rejects(importPage({...base,read,verify:()=>{throw Error('revoked')}}),/revoked/);
  assert.equal(records.b.receipt,undefined);
  await importPage({...base,read});
  await importPage({...base,read});
  assert.deepEqual(calls,['a','b','b','c']);
  assert.deepEqual(progress(Object.values(records)),{stored:2,withheld:1,unavailable:0,pending:0});
  await fs.writeFile(path.join(root,'items.json'),JSON.stringify({gmailHistory:{[base.account]:{messages:records}}}));
  const result=await collectEchoSources({dataRoot:dir});
  assert.equal(result.messages.length,2);
  assert.match(result.messages[1].content,/Sent[\s\S]*Full original b/);
  assert.ok(result.files.some(f=>f.content.includes(result.messages[1].id)));
  await fs.writeFile(path.join(root,records.a.receipt.file),'{}');
  await assert.rejects(publishedMail(reader(root)),/incomplete/);
});

test('archived WhatsApp traffic cannot return on reconnect',async()=>{
  const {archiveFilter}=await import('../lib/whatsapp.mjs');
  const chats={data:{},save(){}},id='person@s.whatsapp.net';
  const filter=archiveFilter(chats,()=>200);
  filter.update([{id,archive:true}]);
  assert.equal(archiveFilter(chats).allow(id,123),false);
  filter.update([{id,archive:false}]);
  assert.equal(archiveFilter(chats).allow(id,199),false);
  assert.equal(archiveFilter(chats).allow(id,201),true);
});

test('retirement requires matching permanent Git blobs, preserves promoted, active and referenced mail and changed reports',async t=>{
  const {execFileSync}=await import('node:child_process');
  const {retireReports}=await import('../../retirement.mjs');
  const {expireMail}=await import('../lib/retention.mjs');
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'verified-'));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',home,...args]);
  const root=path.join(home,'apps/hermes'), hestia=path.join(home,'apps/hestia');
  await fs.mkdir(root,{recursive:true});
  await fs.mkdir(path.join(hestia,'reports'),{recursive:true});
  for(const name of ['old','new']) await fs.writeFile(path.join(hestia,'reports',name+'.md'),'report');
  await fs.writeFile(path.join(root,'contacts.json'),JSON.stringify({imported:[{emails:['known@example.org']}]}));
  const messages={};
  for(const id of ['old','known','live','unknown','wait','active','recent'])
    messages[id]={date:id==='recent'?Date.parse('2026-12-01'):historyStart,
      participants:[{email:(id==='recent'?'active':id)+'@example.org'}]};
  const data={gmailHistory:{me:{messages}},waiting:[{ref:'wait'}],items:{live:{id:'live'}}};
  const store={data,save(){}};
  await importPage({root,provider:'Gmail',account:'me',records:messages,save:store.save,
    read:async id=>({id,subject:'Request',text:'Hello',from:'Sender',to:'Me'})});
  const old=path.join(root,messages.old.receipt.file);
  git('init','-q');
  git('add','.');
  git('-c','user.name=Atlas','-c','user.email=test@example.org','commit','-qm','Initial');
  const expire=()=>expireMail(root,store,home,Date.parse('2027-01-03T10:00:00Z'));
  await assert.rejects(expire());
  await fs.access(old);
  git('update-ref','refs/atlas/publication-main','HEAD');
  await fs.appendFile(path.join(root,messages.unknown.receipt.file),' ');
  await fs.appendFile(path.join(hestia,'reports/new.md'),' edited');
  await retireReports(hestia,home);
  await fs.access(path.join(hestia,'reports/new.md'));
  await assert.rejects(fs.access(path.join(hestia,'reports/old.md')));
  await expire();
  assert.equal(messages.old.receipt.status,'expired');
  await assert.rejects(fs.access(old));
  for(const id of ['known','live','unknown','wait','active','recent']) assert.equal(messages[id].receipt.status,'stored');
  await expire();
});
