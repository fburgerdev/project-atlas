import test from 'node:test';
import assert from 'node:assert/strict';
import {planWorkspace} from '../layout-data.mjs';

test('dated conversations keep stable message positions, separate tools, drafts and events',async()=>{
  const files=new Map([
    ['apps/hestia/threads/t/thread.json',JSON.stringify({id:'t',createdAt:'2026-09-01T22:00:00Z',title:'Reading'})],
    ['apps/hestia/drafts/t.json',JSON.stringify({text:'unsubmitted'})],
    ['apps/hestia/threads/t/messages.jsonl',[
      {id:'a',text:'Question',files:['receipt']},{id:'b',event:true,text:'History'},
      {id:'c',durationMs:21,parts:[{type:'text',text:'Answer'},{type:'tool',name:'Read'}]}
    ].map(row=>JSON.stringify(row)).join('\n')]
  ]);
  const plan=await planWorkspace({names:new Set(files.keys()),text:name=>files.get(name)});
  const folder=[...plan.keys()].find(p=>p.endsWith('/thread.json')).slice(0,-11);
  assert.match(folder,/threads\/2026\/09\/02 Reading/);
  const data=name=>plan.get(folder+name).content;
  assert.equal(data('draft.md'),'unsubmitted');
  assert.doesNotMatch(data('messages.jsonl'),/tool|History|unsubmitted/);
  assert.equal(JSON.parse(data('events.jsonl')).index,1);
  assert.equal(JSON.parse(data('tools.jsonl')).position,1);
  assert.equal(JSON.parse(data('usage.jsonl')).messageId,'c');
  assert.equal(JSON.parse(data('references.json'))[0].files[0],'receipt');
});

test('only promoted identities seed an editable Mnemo note and subsequent checkpoints leave it alone',async()=>{
  const {decideContacts}=await import('../../hermes/lib/contact-review.mjs');
  const data={},id='c'.repeat(64);
  decideContacts({data,save(){}},[{id,title:'Anna',identity:'anna@example.org'}],{ids:[id],decision:'work'});
  const files=new Map([
    ['apps/hermes/items.json',JSON.stringify(data)],
    ['apps/hermes/contacts.json',JSON.stringify({imported:[data.approvedContacts[id],
      {id:'other',type:'person',title:'Bob',aliases:['Bob']} ]})]
  ]);
  const plan=()=>planWorkspace({names:new Set(files.keys()),text:name=>files.get(name)});
  const first=await plan();
  const notes=[...first.keys()].filter(f=>f.startsWith('apps/mnemo/Core/People/'));
  assert.equal(notes.length,1);
  assert.match(first.get(notes[0]).content,/Anna/);
  files.set(notes[0],'Edited manually');
  assert.equal((await plan()).has(notes[0]),false);
});

test('the Hermes contact index links only a filed part of the corresponding message',async()=>{
  const key='c'.repeat(64),file='Conversations/Gmail/me/2026/a.mail';
  const files=new Map([
    ['apps/hermes/items.json',JSON.stringify({gmailHistory:{me:{messages:{a:{participants:[{email:'contact@example.org'}],
      receipt:{file,parts:[{key,part:'4'},{key:'other',part:'3'}]}}}}}})],
    ['apps/hermes/'+file,'{}'],
    ['apps/ktesios/System/catalogue.json',JSON.stringify({device:'hub',folder:'/files',
      files:[{id:'one',revision:'v1',path:'Hermes/file.pdf',mailKey:key}]})]
  ]);
  const plan=await planWorkspace({names:new Set(files.keys()),text:name=>files.get(name)});
  const contact=[...plan.keys()].find(p=>p.endsWith('.contact'));
  const {attachments}=JSON.parse(plan.get(contact).content).messages[0];
  assert.equal(attachments.length,1);
  assert.equal(attachments[0].part,'4');
  assert.equal(attachments[0].ktesios.id,'one');
  const {catalogueEntries}=await import('../../ktesios/catalogue.mjs');
  const [entry]=catalogueEntries(JSON.parse(files.get('apps/ktesios/System/catalogue.json')));
  files.delete('apps/ktesios/System/catalogue.json');
  files.set('apps/ktesios/'+entry.file,entry.markdown.content);
  const updated=await planWorkspace({names:new Set(files.keys()),text:name=>files.get(name)});
  assert.deepEqual(JSON.parse(updated.get(contact).content).messages[0].attachments,attachments);
});
