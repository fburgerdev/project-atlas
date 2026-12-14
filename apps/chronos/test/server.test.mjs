import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { calendarService } from '../lib/service.mjs';
import { hash } from '../lib/calendar.mjs';

const markdown =
  '# Calendar\r\n\r\n| When | What | Unknown | Project |\r\n| --- | --- | --- | --- |\r\n| early 02-2027 | Call [[A|alias]] | leave this alone | [[Moon]] |\r\n\r\nProse.\r\n';
async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chronos-')),
    file = path.join(dir, 'Calendar.md');
  let server;
  t.after(async () => {
    if (server) {
      await new Promise(resolve => server.close(resolve));
      await server.flushInspector();
    }
    await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.writeFile(file, markdown);
  const writes = [];
  const provider = {
    online: true, email:'calendar@example.org',
    account() { return this.email; },
    connected() { return this.online; },
    async write(id,patch,etag,create,request) {
      assert.equal(etag,null);
      assert.equal(request.outbound,true);
      writes.push({id,patch,create});
      if (this.error) throw this.error;
    },
  };
  const opts = {
    dataDir: dir,
    core: dir,
    dir,
    provider,
    serviceKey: 'unit-test-secret',
    atlas:'off', now:()=>new Date('2026-12-01T10:00:00Z'),
    lookups:async()=>({athena:{enabled:true,nodes:[{id:'one',type:'waiting-for',state:'waiting',
      title:'Reply',details:{chaseBy:'2026-12-12',person:'A',waitingOn:'Reply'}}]}}),
  };
  return { opts, start: () => server = createServer(opts), service: calendarService(opts), dir, file, writes, provider };
}

test('row edit preserves unknown cells, loose dates, wiki aliases and CRLF', async (t) => {
  const { service, file } = await setup(t);
  const [row] = await service.entries();
  assert.equal(row.start, '');
  assert.equal(row.project, 'Moon');
  assert.equal(row.title, 'Call [[A|alias]]');
  await service.mutate({
    op: 'update',
    requestId: 'rename',
    id: row.id,
    changes: { title: 'Later | maybe' },
  });
  assert.equal(await fs.readFile(file,'utf8'),markdown);
  const [changed]=await service.entries();
  assert.equal(changed.id,row.id);
  assert.equal(changed.title,'Later | maybe');
  assert.equal(changed.when,'early 02-2027');
});

test('public calendar is read only and trusted service controls mutations', async (t) => {
  const { start } = await setup(t);
  const server = start();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const call = (route, method = 'GET', auth = false, body) =>
    fetch('http://127.0.0.1:' + server.address().port + route, {
      method,
      headers: auth ? { Authorization: 'Bearer unit-test-secret' } : {},
      body: body && JSON.stringify(body),
    });
  assert.equal((await call('/api/entries', 'POST')).status, 405);
  assert.equal((await call('/api/refresh', 'POST')).status, 403);
  assert.equal((await call('/api/mutate', 'POST')).status, 403);
  assert.equal((await call('/api/conflicts')).status, 403);
  const { entries } = await (await call('/api/entries?chase=1')).json();
  assert.equal(entries.length, 2);
  assert.equal(entries[1].readOnly, true);
  assert.equal(
    (
      await call('/api/mutate', 'POST', true, {
        op: 'update',
        id: entries[1].id,
        requestId: 'x',
        changes: { title: 'No' },
      })
    ).status,
    404,
  );
  assert.equal((await call('/api/entries/' + entries[0].id)).status, 200);
  const created = await call('/api/mutate', 'POST', true, {
    op: 'create',
    requestId: 'meeting',
    changes: { title: 'Meeting', start: '2026-12-10', allDay: true },
  });
  assert.equal(created.status, 200);
  const feed = await (await call('/api/events?from=2026-12-09&to=2026-12-11')).json();
  assert.equal(feed.events[0].chronosId, (await created.json()).id);
});

const meeting = {op:'create',requestId:'create',changes:{title:'Meeting',start:'2026-12-09',allDay:true}};

test('offline changes survive restart and publish once to the original account', async t=>{
  const {opts, service, provider, writes}=await setup(t);
  provider.online=false;
  const {id,queued}=await service.mutate(meeting);
  assert.ok(queued);
  const restored=calendarService(opts);
  assert.ok((await restored.mutate(meeting)).replayed);
  await assert.rejects(restored.mutate({...meeting,changes:{title:'Different'}}),/already used/);
  provider.online=true;
  await restored.refresh();
  await restored.refresh();
  assert.equal(writes.length,1);
  assert.ok(writes[0].create);
  assert.equal((await restored.mutate(meeting)).queued,false);
  provider.email='other@example.org';
  await assert.rejects(restored.mutate({op:'delete',requestId:'drop',id}),/account differs/);
  assert.equal(writes.length,1);
  provider.email='calendar@example.org';
  await restored.refresh();
  assert.deepEqual(writes.slice(1),[{id:writes[0].id,patch:null,create:false}]);
  assert.ok(!(await restored.entries()).some(row=>row.id===id));
});

test('uncertain create retries its original identity and stops on a provider conflict',async t=>{
  const {opts,service,provider,writes}=await setup(t);
  provider.error=Error('offline');
  await assert.rejects(service.mutate(meeting),/offline/);
  const restored=calendarService(opts);
  const {id}=await restored.mutate(meeting);
  await assert.rejects(restored.mutate({op:'delete',requestId:'cancel',id}),/pending delivery/);
  provider.error=Object.assign(Error('duplicate'),{status:409});
  await assert.rejects(restored.refresh(),/duplicate/);
  await restored.refresh();
  assert.equal(writes.length,2);
  assert.equal(writes[0].id,writes[1].id);
  assert.deepEqual((await restored.mutate(meeting)).conflict.fields,['delivery']);
});

test('unfinished legacy edits need explicit reconciliation against the current conflict',async t=>{
  const {dir,service,opts,writes}=await setup(t);
  const id='old', target={...meeting.changes,id,kind:'commitment',end:'2026-12-10'};
  const legacy={entries:[target,{...target,id:'imported',source:{google:'external'}}]};
  await fs.writeFile(path.join(dir,'entries.json'),JSON.stringify(legacy));
  const pending={[id]:{target,request:{op:'update',id,changes:{title:'Revised'}}}};
  await fs.writeFile(path.join(dir,'calendar-sync.json'),JSON.stringify({pending,bases:{},done:{},conflicts:{}}));
  await service.refresh();
  const restored=calendarService(opts);
  assert.equal(writes.length,0);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,'calendar-before-outbound.json'))).legacy,legacy);
  const [conflict]=await restored.conflicts();
  assert.deepEqual(conflict.fields,['migration']);
  assert.deepEqual(conflict.request,pending[id].request);
  const resolve={op:'resolve',id,resolution:'update',changes:{title:'Revised'},requestId:'approval'};
  await assert.rejects(restored.mutate({...resolve,expectedConflictHash:'old'}),/Conflict changed/);
  await restored.mutate({...resolve,expectedConflictHash:hash(JSON.stringify(conflict))});
  assert.deepEqual(await restored.conflicts(),[]);
  assert.equal(writes.length,1);
  assert.equal(writes[0].patch.title,'Revised');
});

test('a refused delete preserves the meeting name and retries the same Google ID only after resolution',async t=>{
  const {service,provider,writes}=await setup(t);
  const {id}=await service.mutate(meeting);
  provider.error=Object.assign(Error('Changed'),{status:412});
  const drop={op:'delete',requestId:'cancel',id,origin:'Meeting cancellation'};
  await assert.rejects(service.mutate(drop),/Changed/);
  const {conflict}=await service.mutate(drop);
  assert.equal(conflict.local.title,'Meeting');
  assert.equal(conflict.request.origin,drop.origin);
  assert.equal(conflict.request.op,'delete');
  provider.error=null;
  await service.refresh();
  assert.equal(writes.length,2);
  const approval={op:'resolve',resolution:'delete',id,requestId:'retry-cancel',
    expectedConflictHash:hash(JSON.stringify(conflict))};
  await service.mutate(approval);
  assert.ok((await service.mutate(approval)).replayed);
  assert.equal(writes.length,3);
  assert.deepEqual(writes[1],writes[2]);
  assert.deepEqual(await service.conflicts(),[]);
});
