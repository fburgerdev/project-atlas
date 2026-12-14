import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { collectEchoSources, ownerProjection } from '../lib/echo-sources.mjs';

async function fixture(t) {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'echo-src-'));
  t.after(() => fs.rm(dataRoot, { recursive: true, force: true }));
  return {
    read: owners => collectEchoSources({ dataRoot, owners }),
    owner: app => ownerProjection(dataRoot,app),
    async put(name, value) {
      const file = path.join(dataRoot, name);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
    },
  };
}

test('retained Hermes conversations and Outlook summaries link from contact history; scoped mail stays withheld', async t => {
  const f = await fixture(t);
  await f.put('apps/mnemo/Core/People/Lea Keller (NGO).md', 'Last contacted: 01-12-2026\nEmail: lea@example.org');
  await f.put('apps/hermes/items.json', { items: {
    x: { id:'x', provider:'gmail', account:'private', summary:'OMIT' },
    y: { id:'y', summary:'OMIT' },
    z: { id:'z', source:'outlook', fromEmail:'lea@example.org', subject:'Agenda', summary:'Friday', date:1796774400000 },
    c: { id:'c', source:'outlook', category:'code', subject:'OMIT' },
  } });
  await f.put('apps/hermes/messages.json', { names:{ bob:'Bob' }, messages:{
    m:{ id:'m', chat:'bob', from:'Florian', fromMe:true, text:'See you', date:1796774400000 },
  } });
  const result = await f.read();
  assert.equal(result.messages.length, 2);
  assert.equal(result.people[0].notePath, 'Core/People/Lea Keller (NGO).md');
  assert.equal(result.people[0].lastContact, '09-12-2026');
  const files = Object.fromEntries(result.files.map(f => [f.path, f.content]));
  assert.match(files['Contacts/Index.md'], /Bob/);
  const mail = result.messages.find(m => m.channel === 'Mails');
  assert.ok(files[result.people[0].historyPath].includes('Messages/Mails/' + mail.id + '.md'));
  assert.doesNotMatch(JSON.stringify(result), /OMIT/);
});

test('Chronos, Athena, and Odysseus select published fields and reflect removals on refresh', async t => {
  const f = await fixture(t);
  await f.put('apps/chronos/entries.json', {version:1, entries:[
    {id:'b', title:'Later', start:'2026-12-09', end:'2026-12-10', allDay:true},
    {id:'a', title:'Earlier', start:'2026-12-08', end:'2026-12-09', allDay:true},
  ]});
  await f.put('apps/athena/workflows/demo.json', {instructions:'Place the cards', types:{case:{parents:[null]},card:{parents:['case']}}});
  await f.put('apps/athena/trees/demo.json', {revision:2,nodes:[
    {id:'a', parent:null, title:'Case',type:'case',state:'open'},
    {id:'b', parent:'a', title:'File',type:'card',state:'done'},
  ]});
  await f.put('devices/pi/odysseus/history.json', [{url:'https://example.org/page?token=OMIT', title:'Visit', visits:2,lastVisit:10}]);
  await f.put('devices/pi/odysseus/session.json', {settings:{ageKey:'OMIT'}, archive:[{url:'https://example.org/closed',closedAt:20}]});
  await f.put('apps/odysseus/items/logins/main.json','OMIT');
  await f.put('apps/odysseus/items/space/one.json',{kind:'space',id:'one',data:{name:'Home',pinned:[{url:'https://example.org/pin',title:'Pinned'}]}});
  const result = await f.read();
  assert.deepEqual(result.nodes.map(n => [n.id,n.parentId,n.terminal,n.archived]), [['demo:a',null,false,false],['demo:b','demo:a',true,false]]);
  const files = Object.fromEntries(result.files.map(f => [f.path,f.content]));
  assert.match(files['Core/Calendar.md'], /Earlier[\s\S]+Later/);
  assert.match(files['Browsing/pi/Archive.md'], /example.org\/closed/);
  assert.match(files['Browsing/Spaces/one.md'], /Pinned/);
  assert.doesNotMatch(JSON.stringify(result), /OMIT/);
  await f.put('apps/odysseus/items/space/one.json',{kind:'space',deleted:true,data:null});
  assert.ok(!(await f.read()).files.some(f => f.path === 'Browsing/Spaces/one.md'));
});

test('Odysseus history, archived tabs and pins expose only the web address through the path in Echo', async t => {
  const f = await fixture(t);
  const pages = name => [
    { title: name, url: 'https://example.org/' + name + '?query=OMIT#OMIT' },
    { title: 'OMIT', url: 'https://OMIT:OMIT@example.org/private?token=OMIT#OMIT' },
    { title: 'OMIT', url: 'file:///OMIT' },
  ];
  await f.put('devices/laptop/odysseus/history.json', pages('visited'));
  await f.put('devices/laptop/odysseus/session.json', { archive: pages('closed'), tabs: pages('OMIT') });
  await f.put('apps/odysseus/items/space/home.json', {
    kind: 'space', data: { name: 'Home', pinned: pages('pinned') },
  });
  const result = await f.read();
  const files = Object.fromEntries(result.files.map(file => [file.path, file.content]));
  for (const [file, name] of [['laptop/History', 'visited'], ['laptop/Archive', 'closed'], ['Spaces/home', 'pinned']]) {
    assert.ok(files['Browsing/' + file + '.md'].includes(name + ' · https://example.org/' + name));
  }
  assert.doesNotMatch(JSON.stringify(result), /OMIT/);
});

test('calendar and work publications retain canonical paths and fresher contact dates survive', async t => {
  const f = await fixture(t);
  await f.put('apps/mnemo/Core/Calendar.md', 'Old calendar');
  await f.put('apps/mnemo/Work/Atlas/Agenda.md', 'Old agenda');
  assert.deepEqual((await f.read()).files, []);
  await f.put('apps/chronos/entries.json', { version: 1, entries: [] });
  await f.put('apps/hestia/project-files/Atlas/Agenda.md', 'Current agenda');
  await f.put('apps/mnemo/Core/People/Lea Keller.md', 'Last contacted: 12-12-2026');
  await f.put('apps/hermes/messages.json', {
    names: { lea: 'Lea Keller' },
    messages: { m: { id: 'm', chat: 'lea', from: 'Lea Keller', text: 'Hello', date: 1796774400000 } },
  });
  const result = await f.read();
  const files = Object.fromEntries(result.files.map(file => [file.path, file.content]));
  assert.equal(files['Core/Calendar.md'], '# Calendar\n');
  assert.equal(files['Work/Atlas/Agenda.md'], 'Current agenda');
  assert.equal(result.people[0].lastContact, '');
  assert.ok(files[result.people[0].historyPath]);
});

test('Hestia publishes project documents and shown mail drafts; standalone guidance requires explicit publication', async t => {
  const f = await fixture(t);
  await f.put('apps/hestia/project-files/Current/agenda.md','agenda');
  await f.put('apps/hestia/project-files/Old/agenda.md','OMIT');
  await f.put('apps/mnemo/Archive/Work/Old/agenda.md','archived');
  await f.put('apps/hestia/threads/one/thread.json',{id:'one'});
  await f.put('apps/hestia/threads/one/artifacts.json', {'Draft.md':{versions:[{v:1,by:'you'}]}});
  await f.put('apps/hestia/threads/one/artifacts/Draft.md','---\ntype: mail\nto: lea@example.org\n---\nHello');
  await f.put('apps/hestia/threads/one/artifacts/unshown.md','OMIT');
  await f.put('apps/hestia/drafts/new.json',{text:'OMIT',at:10});
  await f.put('apps/deadalus/config.json','OMIT');
  await f.put('apps/deadalus/echo-publication.json',{version:1,files:[{path:'Agent/Guidance.md',content:'published'}]});
  const result = await f.read();
  assert.deepEqual(result.files.map(f => f.path).sort(), ['Agent/Guidance.md','Artifacts/Mails/Hestia/one/Draft.md','Work/Current/agenda.md']);
  await f.put('apps/deadalus/echo-publication.json',{version:1,files:[{path:'Agent/../secret.md',content:'invalid'}]});
  await assert.rejects(f.read(), /Invalid Echo publication path/);
});

test('current paired owners replace stale snapshots without sharing raw data or accepting another source', async t => {
  const laptop = await fixture(t), hub = await fixture(t);
  for (const [f,label] of [[laptop,'old'],[hub,'current']]) {
    await f.put('apps/athena/workflows/demo.json',{types:{task:{parents:[null]}}});
    await f.put('apps/athena/trees/demo.json',{nodes:[{id:'a',title:label,type:'task',state:'open'}],echo:{cursor:'PRIVATE'}});
    await f.put('apps/chronos/entries.json',{entries:[{id:'b',title:label,internal:'PRIVATE'}]});
    await f.put('apps/deadalus/echo-publication.json',{version:1,files:[{path:'Agent/Review.md',content:label}]});
  }
  const owners = {};
  for (const app of ['chronos','athena','deadalus']) owners[app] = await hub.owner(app);
  assert.doesNotMatch(JSON.stringify(owners),/PRIVATE/);
  const out = await laptop.read(owners);
  assert.deepEqual(out.ownerRecords.map(row=>row.title),['current','current']);
  assert.deepEqual(out.nodes.map(n=>n.title),['current']);
  assert.equal(out.files.find(f=>f.path==='Agent/Review.md').content,'current');
  await assert.rejects(laptop.read({athena:owners.chronos}),/Invalid Echo projection/);
  await assert.rejects(laptop.read({chronos:null}),/Invalid Echo projection/);
  await assert.rejects(hub.owner('hermes'),/Unsupported Echo owner/);
});

test('a corrected deadline reaches the readable tree without exposing mail receipts',async t=>{
  const f=await fixture(t);
  await f.put('apps/athena/workflows/gtd.json',{types:{'next-action':{parents:[null]}}});
  await f.put('apps/athena/trees/gtd.json',{nodes:[{id:'review',type:'next-action',title:'Review contract',
    parent:null,state:'active',details:{due:'2026-12-21',mailRequest:'private-receipt'}}]});
  const result=await f.read();
  assert.match(result.nodes[0].content,/Due 2026-12-21/);
  assert.doesNotMatch(JSON.stringify(result),/private-receipt/);
});
