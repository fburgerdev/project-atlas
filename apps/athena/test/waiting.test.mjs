import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { waitingService, parseRows } from '../lib/waiting.mjs';
import { waitingServer } from '../lib/http.mjs';

const line = '| [[Robin]] | Signed contract | 12-12-2026 |';
const noteText = '# Waiting on a person\n## Work\n' + line + '\n# Waiting on a trigger\n## Work\n' + line;
function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'athena-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = { changes: [], text: noteText, time: 100, answers: [], seen: [] };
  const open = () => waitingService({
    dir, now: () => db.time, note: async () => ({ text: db.text }),
    changes: async since => ({ fetchedAt: Math.max(since, ...db.changes.map(c => c.changedAt)), changes: db.changes.filter(c => c.changedAt > since) }),
    answers: async () => ({ answers: db.answers }),
    assessMessage: async ({ item, rows }) => {
      db.seen.push(item.id);
      if (db.fail) throw new Error('offline');
      const outcome = { promise: 'keep', signed: 'fulfilled', partial: 'clarify' }[item.summary];
      return rows.map(({ id }) => ({ rowId: id, outcome, reason: item.summary, ...(outcome === 'clarify' && { question: 'Does the unsigned copy suffice?' }) }));
    },
    assessAnswer: async ({ text }) => text === 'still unsigned' ? 'keep' : 'clarify',
  });
  const put = (id, summary, date, type = 'added') => db.changes.push({ type, changedAt: ++db.time, item: { id, summary, date } });
  const remove = id => db.changes.push({ type: 'removed', changedAt: ++db.time, id });
  return { db, open, put, remove };
}

test('section, person and full line identify only unique person waits', () => {
  const rows = parseRows(noteText + '\n# Waiting on a person\n## Other\n' + line + '  ');
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].id, rows[1].id);
  assert.equal(rows[1].line, line + '  ');
  assert.deepEqual(parseRows('# Waiting on a person\n## Work\n' + line + '\n' + line), []);
});

test('baseline, same-batch edits, removal, late mail and restart', async t => {
  const { db, open, put, remove } = fixture(t);
  put('historical', 'signed', 40);
  let service = open();
  await service.poll();
  put('historical', 'signed', 40, 'updated');
  put('late', 'signed', 60);
  put('a', 'signed', 104);
  put('a', 'promise', 104, 'updated');
  put('removed', 'signed', 106);
  remove('removed');
  await service.poll();
  assert.deepEqual(db.seen, ['a']);
  assert.deepEqual(await service.work(), { requests: [], resolutions: [] });
  put('a', 'partial', 104, 'updated');
  await service.poll();
  const question = (await service.work()).requests[0];
  const [waitingRow] = service.evidenceChildren('evidence');
  assert.match(waitingRow.title,/Signed contract/);
  assert.equal(waitingRow.hasChildren,true);
  assert.match(service.evidenceChildren(waitingRow.id)[0].title,/Does the unsigned copy suffice/);
  service = open();
  await service.poll();
  assert.equal((await service.work()).requests[0].id, question.id);
  put('b', 'signed', 109);
  db.fail = true;
  await assert.rejects(service.poll(), /offline/);
  db.fail = false;
  await open().poll();
  service = open();
  const work = await service.work();
  assert.deepEqual(work.requests, []);
  assert.equal(work.resolutions[0].line, line);
  db.answers = [{ id: question.id, choice: 'keep' }];
  await service.pullAnswers();
  assert.deepEqual(await service.work(), work);
  assert.equal(await service.applied(question.id, 'removed'), false);
  assert.equal(await service.applied(work.resolutions[0].id, 'removed'), true);
  assert.equal(await open().applied(work.resolutions[0].id, 'removed'), true);
  assert.deepEqual(await open().work(), { requests: [], resolutions: [] });
});

test('free text can clarify again, keep, then a later message can fulfill', async t => {
  const { db, open, put } = fixture(t);
  const service = open();
  await service.poll();
  put('a', 'partial', 101);
  await service.poll();
  const original = (await service.work()).requests[0];
  db.answers.push({ id: original.id, choice: 'text', text: 'uncertain' });
  await service.pullAnswers();
  const followup = (await service.work()).requests[0];
  assert.notEqual(original.id, followup.id);
  await service.pullAnswers();
  assert.equal((await service.work()).requests[0].id, followup.id);
  db.answers.push({ id: followup.id, choice: 'text', text: 'still unsigned' });
  await service.pullAnswers();
  assert.deepEqual(await service.work(), { requests: [], resolutions: [] });
  put('b', 'signed', 102);
  await service.poll();
  assert.equal((await service.work()).resolutions.length, 1);
});

test('edited and newly observed commitments never inherit older evidence or answers', async t => {
  const { db, open, put } = fixture(t);
  const service = open();
  await service.poll();
  put('a', 'partial', 101);
  await service.poll();
  const request = (await service.work()).requests[0];
  db.answers.push({ id: request.id, choice: 'fulfilled' });
  await service.pullAnswers();
  assert.equal((await service.work()).resolutions.length, 1);
  db.time = 150;
  db.text = noteText.replace('Signed contract', 'Signed revised contract');
  await service.pullAnswers();
  put('a', 'signed', 101, 'updated');
  await service.poll();
  assert.deepEqual(await service.work(), { requests: [], resolutions: [] });
});

test('removing a superseding delivery requires a fresh answer to a reopened question', async t => {
  const { db, open, put, remove } = fixture(t);
  const service = open();
  await service.poll();
  put('a', 'partial', 101);
  await service.poll();
  const prior = (await service.work()).requests[0];
  put('b', 'signed', 102);
  await service.poll();
  remove('b');
  await service.poll();
  const reopened = (await service.work()).requests[0];
  assert.notEqual(reopened.id, prior.id);
  db.answers.push({ id: prior.id, choice: 'fulfilled' });
  await service.pullAnswers();
  assert.deepEqual((await service.work()).requests, [reopened]);
  db.answers.push({ id: reopened.id, choice: 'keep' });
  await service.pullAnswers();
  assert.deepEqual(await service.work(), { requests: [], resolutions: [] });
});

test('loopback HTTP serves page, health, work and matching receipt', async t => {
  const { open, put } = fixture(t);
  const service = open();
  await service.poll();
  put('a', 'signed', 101);
  await service.poll();
  const server = waitingServer(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.match(await (await fetch(base)).text(), /<h1>Athena/);
  assert.equal((await (await fetch(base + '/api/health')).json()).ok, true);
  const work = await (await fetch(base + '/api/waiting/work')).json();
  const receipt = { id: work.resolutions[0].id, result: 'removed' };
  const applied = await fetch(base + '/api/waiting/applied', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(receipt) });
  assert.equal(applied.status, 200);
});

