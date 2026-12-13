import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { echoDiff } from '../echo-diff.mjs';

const id = n => String(n).padStart(64, '0');
const record = n => 'Echo/records/' + id(n) + '.json';
const index = rows => rows.map(([n, hash]) => ({ id: id(n), hash }));

function history(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-echo-page-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Atlas', '-c', 'user.email=test@localhost',
    '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(cwd, 'Echo', 'records'), { recursive: true });
  function publish(files) {
    for (const [file, value] of Object.entries(files)) {
      const target = path.join(cwd, file);
      if (value === null) fs.unlinkSync(target);
      else fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
    }
    git('add', '--all');
    git('commit', '-qm', 'publish');
    git('update-ref', 'refs/echo/published', 'HEAD');
    return git('rev-parse', 'HEAD');
  }
  return { dir: path.join(cwd, '.git'), publish };
}

test('general and indexed Echo pages retain UTF-8 bytes, deletion history, index order and pinned cursors', async t => {
  const { dir, publish } = history(t);
  const old = { id: 'old', text: 'deleted 雪\nline' };
  const edited = { id: 'same', text: '🎵 Grüße\n'.repeat(12000) };
  const added = { id: 'new', text: 'café' };
  const from = publish({
    [record(1)]: old, [record(2)]: { id: 'same', text: 'earlier' },
    'Echo/athena.json': index([[1, 'a'], [2, 'b']]), 'Echo/mnemo.json': [],
  });
  const to = publish({
    [record(1)]: null, [record(2)]: edited, [record(3)]: added, 'Echo/Z note.md': 'note',
    'Echo/athena.json': index([[3, 'c'], [2, 'd']]), 'Echo/mnemo.json': index([[3, 'c']]),
  });
  publish({ [record(2)]: { id: 'same', text: 'future' } });
  const first = await echoDiff(dir, { from, to, limit: 2 });
  assert.equal(first.nextCursor, 4, 'both skipped indexes still occupy general cursor positions');
  assert.deepEqual(first.changes, [
    { op: 'add', record: { id: 'Echo/Z note.md', path: 'Echo/Z note.md', author: 'system', source: 'mnemo', kind: 'projection' } },
    { op: 'delete', record: old },
  ]);
  const last = await echoDiff(dir, { from, to, cursor: first.nextCursor });
  assert.deepEqual(last.changes, [{ op: 'edit', record: edited }, { op: 'add', record: added }]);
  assert.equal(last.nextCursor, null);
  const scoped = await echoDiff(dir, { from, to, audience: 'athena' });
  assert.deepEqual(scoped.changes, [...last.changes].reverse());
  assert.deepEqual((await echoDiff(dir, { from, to, audience: 'mnemo' })).changes, [{ op: 'add', record: added }]);
  for (const limit of [0, 101]) await assert.rejects(echoDiff(dir, { from, to, limit }), { statusCode: 400 });
});

test('both page types stop at the byte limit, resume an oversized first record and reject invalid data', async t => {
  const { dir, publish } = history(t);
  const from = publish({ 'Echo/athena.json': [] });
  const to = publish({
    'Echo/athena.json': index([[1, 'a'], [2, 'b'], [3, 'c']]),
    [record(1)]: { id: 1 }, [record(2)]: { id: 2, text: '🎼'.repeat(524288) }, [record(3)]: { id: 3 },
  });
  for (const audience of [undefined, 'athena']) {
    let cursor = 0;
    for (const n of [1, 2, 3]) {
      const result = await echoDiff(dir, { from, to, audience, cursor });
      assert.deepEqual(result.changes.map(c => c.record.id), [n]);
      cursor = result.nextCursor;
      assert.equal(cursor, n === 3 ? null : n + (audience ? 0 : 1));
    }
  }
  const broken = publish({ 'Echo/athena.json': index([[1, 'a'], [4, 'missing']]), [record(3)]: '{invalid' });
  await assert.rejects(echoDiff(dir, { from, to: broken, audience: 'athena' }), /Missing or invalid Echo blob/);
  await assert.rejects(echoDiff(dir, { from: to, to: broken }), SyntaxError);
  const invalid = publish({ 'Echo/athena.json': [{ id: 'bad\nname', hash: 'changed' }] });
  await assert.rejects(echoDiff(dir, { from, to: invalid, audience: 'athena' }), { statusCode: 400 });
});

test('a single record cannot bypass the 32 MiB Git read limit', async t => {
  const { dir, publish } = history(t);
  const to = publish({ [record(1)]: ' '.repeat((32 << 20) + 1) });
  await assert.rejects(echoDiff(dir, { to }), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
});

test('moving an index and its records preserves consumer progress even with a concurrent edit', async t=>{
  const {dir,publish}=history(t);
  const names=n=>'System/Records/'+id(n)+'.json';
  fs.mkdirSync(path.join(dir,'..','System','Records'),{recursive:true});
  const from=publish({[record(1)]:{id:'one'},[record(2)]:{id:'two'},
    'Echo/athena.json':index([[1,'a'],[2,'b']])});
  const to=publish({[record(1)]:null,[record(2)]:null,'Echo/athena.json':null,
    [names(1)]:{id:'one'},[names(2)]:{id:'two',text:'edited'},
    'System/athena.json':index([[1,'a'],[2,'c']])});
  for (const audience of [undefined,'athena']) assert.deepEqual((await echoDiff(dir,{from,to,audience})).changes,
    [{op:'edit',record:{id:'two',text:'edited'}}]);
});
