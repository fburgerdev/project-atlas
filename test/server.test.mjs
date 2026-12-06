import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

async function start(extra = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chronos-'));
  const projectsFile = path.join(dir, 'Projects Index.md');
  await fs.writeFile(projectsFile, '# Projects Index\n\n## [[KStW]]\n\n- [[Veganuary 2027]] — x\n\n## Other\n');
  const server = createServer({ dataDir: dir, projectsFile, ...extra });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, method = 'GET', body) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, type, body: type.includes('json') ? await res.json() : await res.text() };
  };
  return { dir, call, close: () => server.close() };
}

test('health, page, icon, no path traversal', async () => {
  const s = await start();
  try {
    assert.deepEqual((await s.call('/api/health')).body, { ok: true, app: 'chronos' });
    assert.match((await s.call('/')).body, /Chronos/);
    assert.equal((await s.call('/icon.svg')).type, 'image/svg+xml');
    assert.notEqual((await s.call('/%2e%2e/server.mjs')).status, 200);
  } finally { s.close(); }
});

test('entries: add, list by range, change, delete, kept on disk', async () => {
  const s = await start();
  try {
    const a = await s.call('/api/entries', 'POST', { title: 'Call Jörg', start: '2026-12-08T10:00:00+01:00', end: '2026-12-08T10:30:00+01:00', project: 'Veganuary 2027', kind: 'action' });
    assert.equal(a.status, 201);
    const id = a.body.entry.id;
    await s.call('/api/entries', 'POST', { title: 'Holiday', allDay: true, start: '2026-12-24', end: '2026-12-27' });
    assert.equal((await s.call('/api/entries', 'POST', { title: '', start: '2026-12-08T10:00:00+01:00' })).status, 400);

    const week = (await s.call('/api/entries?from=2026-12-07&to=2026-12-14')).body.entries;
    assert.deepEqual(week.map((e) => e.title), ['Call Jörg']);
    const xmas = (await s.call('/api/entries?from=2026-12-26&to=2026-12-27')).body.entries;
    assert.deepEqual(xmas.map((e) => e.title), ['Holiday']);

    const p = await s.call(`/api/entries/${id}`, 'PATCH', { title: 'Call Jörg Junker' });
    assert.equal(p.body.entry.title, 'Call Jörg Junker');
    assert.equal(p.body.entry.project, 'Veganuary 2027');

    const saved = JSON.parse(await fs.readFile(path.join(s.dir, 'entries.json'), 'utf8'));
    assert.equal(saved.entries.length, 2);

    assert.equal((await s.call(`/api/entries/${id}`, 'DELETE')).status, 200);
    assert.equal((await s.call(`/api/entries/${id}`)).status, 404);
  } finally { s.close(); }
});

test('projects come from the brain, plus names used on entries', async () => {
  const s = await start();
  try {
    await s.call('/api/entries', 'POST', { title: 'x', start: '2026-12-08T10:00:00+01:00', project: 'Chronos' });
    const names = (await s.call('/api/projects')).body.projects.map((p) => `${p.name}/${p.kind}/${p.area}`);
    assert.deepEqual(names, ['KStW/area/', 'Veganuary 2027/project/KStW', 'Chronos/other/']);
  } finally { s.close(); }
});

test('Google import adds once, refreshes after, keeps the project set in Chronos', async () => {
  let title = 'EuroTier';
  const fetchGoogle = async () => [{ title, allDay: false, start: '2026-12-10T09:00:00+01:00', end: '2026-12-10T17:00:00+01:00', source: { google: 'g1' } }];
  const s = await start({ fetchGoogle });
  try {
    assert.deepEqual((await s.call('/api/import/google', 'POST', {})).body, { fetched: 1, added: 1, updated: 0, skipped: 0 });
    const [e] = (await s.call('/api/entries')).body.entries;
    await s.call(`/api/entries/${e.id}`, 'PATCH', { project: 'Flagship Farm' });
    title = 'EuroTier Hannover';
    assert.equal((await s.call('/api/import/google', 'POST', {})).body.updated, 1);
    const [after] = (await s.call('/api/entries')).body.entries;
    assert.equal(after.title, 'EuroTier Hannover');
    assert.equal(after.project, 'Flagship Farm');
    assert.equal(after.id, e.id);
  } finally { s.close(); }
});

test('the .ics feed lists entries', async () => {
  const s = await start();
  try {
    await s.call('/api/entries', 'POST', { title: 'Plenum, KStW', start: '2026-12-08T18:00:00+01:00', project: 'KStW' });
    const r = await s.call('/calendar.ics');
    assert.match(r.type, /text\/calendar/);
    assert.match(r.body, /SUMMARY:Plenum\\, KStW/);
    assert.match(r.body, /DTSTART:20261208T170000Z/);
  } finally { s.close(); }
});
