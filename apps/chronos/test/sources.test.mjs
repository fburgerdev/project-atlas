import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createServer } from '../server.mjs';
import { createServer as agoraServer } from '../../agora/server.mjs';
import { waitingServer } from '../../athena/lib/http.mjs';
import { workCalendar } from '../../athena/lib/calendar.mjs';
import { treeStore } from '../../athena/lib/tree.mjs';
import { assignEntries, atlasSources } from '../lib/sources.mjs';

async function listen(t, server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port;
}

test('default server discovers real sources, assigns reads/mutations, filters memberships and publishes work dates and keeps chases local', async t => {
  const brain = await fs.mkdtemp(path.join(os.tmpdir(), 'chronos-sources-'));
  t.after(() => fs.rm(brain, { recursive: true, force: true }));
  const core = path.join(brain, 'Core'), people = path.join(core, 'People');
  await fs.mkdir(people, { recursive: true });
  await fs.writeFile(path.join(people, 'People Index.md'), '## Field team\n- [[Taylor Example (Lead)]]\n## Site team\n- [[Taylor Example (Lead)]]\n');
  await fs.writeFile(path.join(people, 'Taylor Example (Lead).md'), '- **Email:** taylor@example.org\n');
  const file = path.join(core, 'Calendar.md');
  await fs.writeFile(file, '| When | What | Project |\n|---|---|---|\n| 12-12-2026 | Pilot visit with Taylor Example | [[Pilot]] |\n');
  const trees = treeStore(path.join(brain, 'trees')), add = (type, title, parent) => trees.apply('gtd', {
    op: 'add', type, title, parent, revision: trees.read('gtd').revision,
  }).id;
  const area = add('area', 'Growth'), project = add('project', 'Pilot', area);
  trees.transaction('gtd',tree=>{
    tree.nodes.push({id:'w',title:'Reply',type:'waiting-for',parent:project,state:'waiting',
      details:{person:'Taylor Example',waitingOn:'Reply',chaseBy:'2026-12-13'}});
    return {};
  });
  const dir=path.join(brain,'athena');
  await fs.mkdir(dir);
  const calendar=workCalendar(dir,trees,async()=>({choices:[]}));
  const apps = {
    athena: await listen(t, waitingServer({calendar}, trees)), agora: await listen(t, agoraServer({ brain })),
  };
  const atlas = await listen(t, http.createServer((req, res) => {
    assert.equal(req.url, '/api/discovery');
    res.end(JSON.stringify({ apps, cached: false }));
  }));
  const writes=[];
  let failGoogle = false;
  const provider = {
    connected: () => true,
    write: async (id,patch) => {
      writes.push({id,patch});
      if (failGoogle) throw Error('Google unavailable');
    },
  };
  const url = await listen(t, createServer({
    core, dataDir: brain, atlas, provider, serviceKey: 'key', now:()=>new Date('2026-12-01'),
  }));
  const get = async route => {
    const res = await fetch(url + route);
    assert.equal(res.status, 200);
    return res.json();
  };
  const post = (route, headers, body) => fetch(url + route, { method: 'POST', headers, body });
  const refresh = () => post('/api/view/refresh', { origin: url });
  const mutate = (changes,requestId='explicit') => post('/api/mutate', { authorization: 'Bearer key' },
    JSON.stringify({ op: 'update', requestId, id: row.id, changes }));
  const lookups = await get('/api/lookups');
  assert.equal(lookups.athena.enabled, true);
  assert.equal(lookups.athena.nodes.find(n => n.id === project).parentId, area);
  assert.equal(lookups.agora.enabled, true);
  const person = lookups.agora.nodes.find(n => n.type === 'person');
  assert.equal(person.parentIds.length, 2);
  assert.equal(person.emails, undefined);
  for (const headers of [{}, { origin: 'https://other.invalid' }, { origin: url, 'sec-fetch-site': 'cross-site' },
    { origin: url, 'x-forwarded-for': '192.0.2.1' }, { origin: url, authorization: 'Bearer key' }])
    assert.equal((await post('/api/view/refresh', headers)).status, 403);
  assert.equal(writes.length,0);
  assert.equal((await refresh()).status,200);
  assert.equal(writes.length,1);
  assert.equal(writes[0].patch.title,'Pilot visit with Taylor Example');
  const { entries: [row, chase] } = await get('/api/entries?chase=1');
  for (const e of [row, chase]) assert.deepEqual(e.assignments, { athena: project, agora: person.id });
  for (const group of person.parentIds) {
    const { entries } = await get('/api/entries?athena=' + area + '&agora=' + group);
    assert.equal(entries.length, 1);
  }
  assert.equal(chase.readOnly,true);
  assert.equal(row.owner,'athena');
  assert.equal(calendar.read().entries[0].id,row.id);
  const changed = await mutate({ assignments: { athena: area } });
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).entry.assignments.athena,area);
  trees.apply('gtd', { op: 'rename', id: area, title: 'Development', revision: trees.read('gtd').revision });
  assert.equal((await refresh()).status, 200);
  const status = await get('/api/status');
  for (const s of Object.values(status.sources)) {
    assert.ok(Date.parse(s.refreshedAt));
    assert.ok(!s.error);
    assert.ok(s.manageUrl.startsWith(atlas + '/#'));
  }
  await fs.rename(path.join(people, 'People Index.md'), path.join(people, 'index.offline'));

  assert.equal((await refresh()).status, 200);
  const stale = await get('/api/lookups');
  assert.equal(stale.athena.enabled, true);
  assert.equal(stale.agora.enabled, true);
  assert.ok(stale.agora.error);
  assert.equal(stale.agora.refreshedAt, status.sources.agora.refreshedAt);
  assert.deepEqual((await get('/api/entries/' + row.id)).entry.assignments, { athena: area, agora: person.id });
  failGoogle = true;
  assert.equal((await mutate({title:"Changed"},"change")).ok,false);
  assert.equal((await refresh()).ok, false);
  assert.equal((await get('/api/status')).sources.google.error, 'Google unavailable');
  assert.equal((await get('/api/entries')).entries.length, 1);
  apps.agora = url;
  failGoogle = false;
  assert.equal((await refresh()).status, 200);
  assert.equal((await get('/api/lookups')).agora.nodes.length, 0);
  delete apps.athena;
  assert.equal((await refresh()).ok,false);
  assert.equal((await fetch(url+'/api/entries')).ok,false);
  const history = (await get('/api/inspector/exchanges')).rows;
  for (const id of ['discover','trees','tree','people','entries','entry','mutate','view-refresh'])
    assert.ok(history.some(row => row.operation === id && row.status === 200), id);
  assert.ok(history.some(row => row.operation === 'people' && row.status >= 400));
  assert.doesNotMatch(JSON.stringify(history), /Taylor|taylor@example|Pilot visit/);
  const restarted = await listen(t, createServer({ core, dataDir: brain, atlas, provider }));
  const afterRestart = await (await fetch(restarted + '/api/status')).json();
  assert.equal(afterRestart.sources.agora.refreshedAt, status.sources.agora.refreshedAt);
  assert.ok(afterRestart.sources.agora.error);
});

test('generic workflow depth, ambiguous labels, independent guests and explicit choices', () => {
  const node = (id, title, parentId, type) => ({ id, parentId, title, type });
  const lookups = {
    athena: { enabled: true, nodes: [node('p', 'Orders', null, 'process'), node('c', 'North Park', 'p', 'case'),
      node('x', 'Sign off', 'c', 'custom'), node('b', 'Park', null, 'custom'), node('y', 'Sign off', 'b', 'custom')] },
    agora: { enabled: true, nodes: [{ ...node('a', 'Robin', null, 'person'), emails: ['a@example.org'] },
      { ...node('b', 'Robin', null, 'person'), emails: ['b@example.org'] }] },
  };
  const assignments = entry => assignEntries([entry], lookups)[0].assignments;
  assert.deepEqual(assignments({ title: 'Sign off with Robin' }), {});
  assert.deepEqual(assignments({ title: 'Sign off for North Park', project: 'Orders' }), { athena: 'x' });
  assert.deepEqual(assignments({ title: 'North Park visit' }), { athena: 'c' });
  assert.deepEqual(assignments({ title: 'North Park or Park', project: 'Orders' }), { athena: 'c' });
  assert.deepEqual(assignments({ title: 'Robin', guests: ['a@example.org', 'b@example.org'] }), { agora: ['a', 'b'] });
  assert.deepEqual(assignments({ title: 'North Park', assignments: { athena: 'p' } }), { athena: 'p' });
});

test('calendar participant matching uses one directory at a time under the legacy agora key', async () => {
  const apps = { agora: 'http://agora.test/', hermes: 'http://hermes.test/' };
  const lookup = atlasSources('http://atlas.test/', async (_id, url) => {
    if (url.pathname === '/api/discovery') return Response.json({ apps });
    if (url.pathname !== '/api/hierarchy') return new Response(null, { status: 404 });
    const id = url.hostname === 'hermes.test' ? 'contact' : 'vault-person';
    return Response.json({ nodes: [{ id, type: 'person', title: 'Sam', emails: ['sam@example.org'] }] });
  });
  const event = { title: 'Visit', guests: ['sam@example.org'] };
  const participants = async () => assignEntries([event], await lookup(true))[0].assignments;
  assert.deepEqual(await participants(), { agora: 'contact' });
  delete apps.agora;
  assert.deepEqual(await participants(), { agora: 'contact' });
  delete apps.hermes;
  apps.agora = 'http://agora.test/';
  assert.deepEqual(await participants(), { agora: 'vault-person' });
  delete apps.agora;
  assert.deepEqual(await participants(), {});
  assert.equal(event.assignments, undefined, 'matching a guest leaves the stored event untouched');
});
