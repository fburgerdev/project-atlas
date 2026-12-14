import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from '../../chronos/server.mjs';
import * as chronos from '../server/chronos.js';
import * as google from '../server/google.js';
import * as store from '../server/store.js';
import { collectConflicts, reportRejected } from '../server/calendarconflicts.js';
import { moveEvent, syncCalendarThreads } from '../server/events.js';
import { DATA_DIR } from '../server/config.js';
import http from 'node:http';

test('calendar tools, Events moves, conflict answers and brain filing share one Chronos backend', async t => {
  const file = path.join(DATA_DIR, 'Calendar.md');
  await fs.writeFile(file, '# Calendar\n\n| When | What | Project |\n| --- | --- | --- |\n');
  const remotes = new Map(), writes = [];
  let online = false, rejectEdit = false;
  const provider = {
    connected: () => online,
    async write(id, patch, etag, create, req) {
      const old = remotes.get(id);
      assert.equal(etag, null);
      writes.push(req);
      if (rejectEdit) throw Object.assign(Error('Provider refused edit'),{status:412});
      if (!patch) return remotes.delete(id);
      const entry = { ...old?.entry, ...patch, ...patch.schedule, source: { google: id },
        guests: req.guests || old?.entry.guests || [], meet: req.meet ? 'https://meet.example/fixture' : old?.entry.meet };
      delete entry.schedule;
      remotes.set(id, { id, entry });
      return {attendees:entry.guests.map(email=>({email})),hangoutLink:entry.meet};
    },
  };
  const serviceKey = randomUUID();
  const server = createServer({ dataDir: DATA_DIR, core: DATA_DIR, serviceKey, provider,
    atlas:'off',now:()=>new Date('2026-12-01') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  process.env.CHRONOS_URL = 'http://127.0.0.1:' + server.address().port;
  process.env.CHRONOS_SERVICE_KEY = serviceKey;
  await chronos.discover({});
  google.initGoogle({ google: {} });
  google.setHttp(() => assert.fail('Unexpected direct provider request'));
  const context = { threadId: 'thread-12', scope: 'thread-12-msg-3', source: 'Hestia thread 12: our requested title' };
  const invites = [];
  const tools = await google.buildGoogleServer({ calendarOnly: true, calendarContext: context, onInvite: value => invites.push(value) });
  const invoke = async (server, name, args) => {
    const result = await server.tools.find(tool => tool.name === name).handler(args);
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const create = { title: 'Call', start: '2027-01-11T12:00:00Z', end: '2027-01-11T13:00:00Z', guests: ['friend@example.org'], meet: true };
  const queued = await invoke(tools, 'calendar_create', create);
  assert.equal(queued.queued, true);
  assert.equal(invites.length, 0);
  online = true;
  await chronos.refresh();
  const applied = await invoke(tools, 'calendar_create', create);
  assert.deepEqual(applied.invited, create.guests);
  assert.equal(applied.meet, 'https://meet.example/fixture');
  assert.equal((await invoke(tools, 'calendar_create', create)).replayed, true);
  assert.equal((await google.calendarCreate(create, { ...context, scope: 'thread-12-msg-4' })).replayed, true);
  assert.equal(invites.length, 0, 'a receipt replay must not announce another invitation');
  assert.equal(writes.length, 1);
  const [event] = await invoke(tools, 'calendar_list', { from: '2027-01-01', to: '2027-02-01', query: 'Call', max: 1 });
  assert.notEqual(event.id, event.chronosId);
  const thread = store.createThread({ title: create.title, kind: 'event' });
  store.updateThread(thread.id, { event: { calendarId: event.id, started: true, start: Date.parse(event.start), end: Date.parse(event.end) } });
  assert.match(await moveEvent({ fromThreadId: thread.id, start: '2027-01-12T12:00:00Z', calendarContext: context }), /Chronos applied/);
  assert.equal(store.getThread(thread.id).event.chronosId, event.chronosId);
  assert.equal(writes.length, 2);

  rejectEdit=true;
  const edit={ id:event.chronosId, op:'update', changes:{title:'Our edit'}, source:'message 3' };
  await assert.rejects(invoke(tools,'calendar_file',edit));
  rejectEdit=false;
  const conflict=await invoke(tools,'calendar_file',edit);
  assert.deepEqual(conflict.conflict.fields,['delivery']);
  const asked = [];
  const dispatch = (id, text) => { asked.push(id); store.appendMessage(id, { role: 'user', text, auto: true }); };
  await collectConflicts(dispatch);
  await collectConflicts(dispatch);
  assert.equal(asked.length, 1);
  const [brief] = store.readMessages(asked[0]);
  for (const phrase of ['Our edit', 'delivery', context.source]) assert.ok(brief.text.includes(phrase));
  const conflictContext={...context, threadId:asked[0],conflict:store.getThread(asked[0]).calendarConflict};
  const openingTools=await google.buildGoogleServer({calendarContext:conflictContext,calendarOnly:true});
  assert.deepEqual(openingTools.tools.map(t=>t.name),['calendar_list']);
  store.appendMessage(asked[0],{role:'user',text:'Update this to Settled now.'});
  const answerTools = await google.buildGoogleServer({calendarContext:conflictContext});
  await assert.rejects(chronos.mutate({ op: 'resolve', id: event.chronosId, resolution: 'delete', expectedConflictHash: 'superseded', requestId: 'stale-answer' }), /conflict changed/i);
  const answer = await invoke(answerTools, 'calendar_resolve', { resolution: 'update', changes: { title: 'Settled' } });
  assert.equal(answer.entry.title, 'Settled');
  assert.equal((await invoke(answerTools, 'calendar_resolve', { resolution: 'update', changes: { title: 'Settled' } })).replayed, true);
  assert.equal(remotes.get(event.id).entry.title, 'Settled');
  assert.deepEqual(await chronos.conflicts(), []);

  const filer = await google.buildGoogleServer({ calendarOnly: true, calendarContext: { filing: true, source: 'brain update' } });
  assert.ok(!filer.tools.some(t => t.name === 'calendar_create'));
  const filing = { op: 'create', changes: { title: 'Submit form', when: 'early 02-2027', kind: 'task' }, source: 'mail-17' };
  assert.equal((await invoke(filer, 'calendar_file', filing)).queued, true);
  assert.equal((await invoke(filer, 'calendar_file', filing)).queued, true);
  await chronos.drain();
  const tasks = (await chronos.entries()).filter(e => e.title === 'Submit form');
  assert.equal(tasks.length, 1);
  await invoke(tools, 'calendar_file', { op: 'delete', id: tasks[0].id, source: 'message 5' });
  assert.ok(!(await chronos.entries()).some(e => e.id === tasks[0].id));
  assert.equal(writes.length, 4, 'filing a flexible task never writes Google');
  await invoke(tools, 'calendar_file', { op: 'delete', id: event.chronosId, source: 'message 6' });
  await syncCalendarThreads();
  assert.equal(store.getThread(thread.id).kind, 'chat', 'keeps the existing discussion after its appointment is removed');
  const missing = await invoke(filer, 'calendar_file', { op: 'update', id: 'missing-row', changes: { title: 'Review' }, source: 'mail-18' });
  await chronos.drain(reportRejected);
  assert.ok(store.listThreads().some(t => t.feedKey === 'chronos-rejected-' + missing.requestId));
});

test('replaying a filed confirmation after cancellation leaves the other meeting with the same title intact', async t => {
  const dir = await fs.mkdtemp(path.join(DATA_DIR, 'filed-meetings-'));
  const serviceKey = randomUUID();
  const server = createServer({ dataDir: dir, core: dir, atlas: 'off', serviceKey, provider: { connected: () => false } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await server.flushInspector();
    delete process.env.CHRONOS_URL;
    delete process.env.CHRONOS_SERVICE_KEY;
  });
  process.env.CHRONOS_URL = 'http://127.0.0.1:' + server.address().port;
  process.env.CHRONOS_SERVICE_KEY = serviceKey;
  await chronos.discover({});
  const filer = await google.buildGoogleServer({ calendarOnly: true, calendarContext: { filing: true, source: 'brain update' } });
  const tool = filer.tools.find(tool => tool.name === 'calendar_file');
  async function file(request) {
    const result = await tool.handler(request);
    assert.ok(!result.isError, result.content[0].text);
    assert.equal(JSON.parse(result.content[0].text).queued, true);
    await chronos.drain((_, reason) => assert.fail(reason));
    assert.deepEqual(await fs.readdir(path.join(DATA_DIR, 'chronos-outbox')), []);
  }
  const meeting = day => ({
    op: 'create', source: 'confirmation-' + day,
    changes: { title: 'Review', start: day + 'T09:00:00Z', end: day + 'T10:00:00Z' },
  });
  const first = meeting('2027-01-11');
  await file(first);
  const [booked] = await chronos.entries();
  await file(first);
  await file(meeting('2027-01-18'));
  const rows = await chronos.entries();
  assert.equal(rows.length, 2);
  const other = rows.find(row => row.id !== booked.id);
  assert.equal(other.title, booked.title);
  const cancellation = { op: 'delete', id: booked.id, source: 'cancel-11' };
  await file(cancellation);
  await file(cancellation);
  await file(first);
  assert.deepEqual(await chronos.entries(), [other]);
});

test('discovery selects registered or managed Chronos and keeps its route during a coordinator outage', async t => {
  delete process.env.CHRONOS_URL;
  delete process.env.CHRONOS_SERVICE_KEY;
  process.env.CHRONOS_KEY_FILE = path.join(DATA_DIR, 'fixture.key');
  await fs.writeFile(process.env.CHRONOS_KEY_FILE, 'fixture\n');
  let mode = 'registry';
  const atlas = http.createServer((req, res) => {
    if (mode === 'down') { res.writeHead(503); return res.end(); }
    if (req.url === '/api/discovery/chronos') {
      if (mode !== 'registry') { res.writeHead(404); return res.end(); }
      return res.end(JSON.stringify({ url: 'http://127.0.0.1:4721' }));
    }
    res.end(JSON.stringify({ apps: mode === 'runner' ? [{ name: 'chronos', port: 4722 }] : [] }));
  });
  await new Promise(resolve => atlas.listen(0, '127.0.0.1', resolve));
  t.after(() => atlas.close());
  process.env.ATLAS_URL = 'http://127.0.0.1:' + atlas.address().port;
  assert.equal(await chronos.discover({}), 'http://127.0.0.1:4721');
  assert.ok(chronos.authorized('Bearer fixture'));
  mode = 'runner';
  assert.equal(await chronos.discover({}), 'http://127.0.0.1:4722');
  mode = 'down';
  assert.equal(await chronos.discover({}), 'http://127.0.0.1:4722');
  mode = 'disabled';
  await chronos.discover({});
  assert.equal(chronos.enabled(), false);
  assert.equal(chronos.authorized('Bearer fixture'), false);
});
