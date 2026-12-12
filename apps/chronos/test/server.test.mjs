import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { calendarService } from '../lib/service.mjs';
import { document, hash } from '../lib/calendar.mjs';

const markdown =
  '# Calendar\r\n\r\n| When | What | Unknown | Project |\r\n| --- | --- | --- | --- |\r\n| early 02-2027 | Call [[A|alias]] | leave this alone | [[Moon]] |\r\n\r\nProse.\r\n';
const remoteEntry = {
  title: 'Call',
  start: '2026-12-10',
  end: '2026-12-11',
  allDay: true,
  location: '',
  notes: '',
  guests: [],
  source: { google: 'abc' },
};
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
  const remote = new Map(),
    writes = [];
  const provider = {
    online: true,
    connected() {
      return this.online;
    },
    async list() {
      return structuredClone([...remote.values()]);
    },
    async get(id) {
      return structuredClone(remote.get(id));
    },
    async write(id, patch, etag, create) {
      writes.push({ id, patch, etag, create });
      const old = remote.get(id);
      assert.equal(etag, old?.etag);
      if (!patch) return remote.delete(id);
      const entry = { ...old?.entry, ...patch, ...patch.schedule, source: { google: id } };
      delete entry.schedule;
      remote.set(id, { id, entry, etag: 'v' + (writes.length + 2) });
    },
  };
  const opts = {
    dataDir: dir,
    core: dir,
    dir,
    provider,
    serviceKey: 'unit-test-secret',
    async writeCalendar({ beforeHash, text }) {
      assert.equal(hash(await fs.readFile(file, 'utf8')), beforeHash);
      await fs.writeFile(file, text);
    },
  };
  return { opts, start: () => server = createServer(opts), service: calendarService(opts), dir, file, remote, writes, provider };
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
  const after = await fs.readFile(file, 'utf8');
  assert.equal(after.replace(/Later \\\| maybe <!--chronos:.*?-->/, 'Call [[A|alias]]'), markdown);
  assert.equal(document(after).entries[0].id, row.id);
  assert.equal(document(after).entries[0].title, 'Later | maybe');
});

test('public calendar is read only and trusted service controls mutations', async (t) => {
  const { start, dir } = await setup(t);
  await fs.writeFile(
    path.join(dir, 'Waiting For.md'),
    '## Project\n| Person | Waiting on | Chase by |\n|---|---|---|\n| A | Reply | 12-12-2026 |\n',
  );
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

test('provider move and trusted rename merge with a minimal conditional patch', async (t) => {
  const { service, remote, writes } = await setup(t);
  remote.set('abc', { id: 'abc', etag: 'v1', entry: remoteEntry });
  await service.refresh();
  const id = (await service.entries()).find((e) => e.source.google).id;
  remote.set('abc', {
    id: 'abc',
    etag: 'v2',
    entry: { ...remoteEntry, start: '2026-12-14', end: '2026-12-15' },
  });
  const req = { op: 'update', id, requestId: 'rename', changes: { title: 'New name' } };
  const result = await service.mutate(req);
  assert.equal(result.entry.start, '2026-12-14');
  assert.equal(result.entry.title, 'New name');
  assert.deepEqual(writes, [{ id: 'abc', etag: 'v2', create: false, patch: { title: 'New name' } }]);
  assert.equal((await service.mutate(req)).replayed, true);
});

test('same-field conflict persists across restart including original request and resolves conditionally', async (t) => {
  const { opts, service, remote, writes } = await setup(t);
  remote.set('abc', { id: 'abc', etag: 'v1', entry: remoteEntry });
  await service.refresh();
  const id = (await service.entries()).find((e) => e.source.google).id;
  remote.set('abc', { id: 'abc', etag: 'v2', entry: { ...remoteEntry, title: 'Their edit' } });
  const req = {
    op: 'update',
    id,
    requestId: 'rename',
    changes: { title: 'Our edit' },
    reason: 'Requested in the call',
  };
  assert.deepEqual((await service.mutate(req)).conflict.fields, ['title']);
  const restarted = calendarService(opts);
  assert.deepEqual((await restarted.conflicts())[0].request, req);
  assert.equal(writes.length, 0);
  assert.equal(
    (
      await restarted.mutate({
        op: 'resolve',
        resolution: 'update',
        requestId: 'resolution',
        id,
        changes: { title: 'Together' },
      })
    ).entry.title,
    'Together',
  );
  assert.equal(writes[0].etag, 'v2');
});

test('offline create and failure after provider write recover using the same identity, then delete', async (t) => {
  const { opts, service, provider, writes, remote } = await setup(t);
  provider.online = false;
  const req = {
    op: 'create',
    google: true,
    requestId: 'create',
    changes: { title: 'Meeting', start: '2026-12-09', allDay: true },
  };
  const { id, queued } = await service.mutate(req);
  assert.equal(queued, true);
  provider.online = true;
  const get = provider.get;
  let once = true;
  provider.get = async (gid) => {
    if (once && remote.has(gid)) {
      once = false;
      throw Error('offline');
    }
    return get(gid);
  };
  await assert.rejects(service.refresh(), /offline/);
  const restored = calendarService(opts);
  await restored.refresh();
  assert.equal(writes.length, 1);
  assert.equal(remote.size, 1);
  assert.equal((await restored.entries()).find((e) => e.id === id).title, 'Meeting');
  await restored.mutate({ op: 'delete', requestId: 'drop', id });
  assert.equal(remote.size, 0);
  assert.equal(
    (await restored.entries()).some((e) => e.id === id),
    false,
  );
});

test('legacy JSON survives migration, repeat pulls and remote cancellation', async (t) => {
  const { service, dir, remote } = await setup(t);
  const legacy = JSON.stringify({
    entries: [{ ...remoteEntry, kind: 'action', project: 'Moon', id: 'legacy-local' }],
  });
  const file = path.join(dir, 'entries.json');
  await fs.writeFile(file, legacy);
  remote.set('abc', { id: 'abc', etag: 'v1', entry: remoteEntry });
  assert.equal((await service.entries()).find((e) => e.id === 'legacy-local').legacy, true);
  await service.refresh();
  await service.refresh();
  const linked = (await service.entries()).filter((e) => e.source?.google === 'abc');
  assert.equal(linked.length, 1);
  assert.equal(linked[0].kind, 'task');
  assert.equal(linked[0].id, 'legacy-local');
  remote.set('abc', { id: 'abc', etag: 'v2', entry: null, cancelled: true });
  await service.refresh();
  assert.equal(
    (await service.entries()).some((e) => e.id === 'legacy-local'),
    false,
  );
  assert.equal(await fs.readFile(file, 'utf8'), legacy);
});

test('concurrent provider change after list retries the conditional patch against fresh state', async (t) => {
  const { service, remote, provider, writes } = await setup(t);
  remote.set('abc', { id: 'abc', etag: 'v1', entry: remoteEntry });
  await service.refresh();
  const id = (await service.entries()).find((e) => e.source.google).id;
  const write = provider.write;
  let attempts = 0;
  provider.write = async (...args) => {
    if (attempts++ === 0) {
      remote.set('abc', { id: 'abc', etag: 'v2', entry: { ...remoteEntry, location: 'Room 4' } });
      throw Object.assign(Error('Changed'), { status: 412 });
    }
    return write(...args);
  };
  const result = await service.mutate({ op: 'update', id, requestId: 'rename', changes: { title: 'New' } });
  assert.equal(result.entry.location, 'Room 4');
  assert.equal(writes[0].etag, 'v2');
  assert.equal(attempts, 2);
});
