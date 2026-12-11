import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect, makeCheck } from '../guard.mjs';
import { createDataHome } from '../datahome.mjs';

const text = (s) => () => Buffer.from(s);

test('names, documents, contents and sizes are judged; encrypted and allowed files pass', () => {
  const check = makeCheck({ allow: ['apps/foo/logo.png','apps/lyra/'] });
  for (const name of ['spotify.local.json','spotify.local.json.tmp','music.db-wal','music.db-shm','music.db-journal'])
    assert.match(check('apps/lyra/'+name,10,text('data')),/device-local/);
  assert.match(check('apps/hestia/threads/t/uploads/Chrome Passwords Private.csv', 10, text('x')), /password/);
  assert.match(check('apps/x/server.pem', 10, text('x')), /key or certificate/);
  assert.match(check('apps/x/.env', 10, text('X=1')), /environment/);
  assert.match(check('apps/hermes/whatsapp-auth/creds.json', 10, text('{}')), /login session/);
  assert.match(check('apps/x/baileys_auth_info/session-1.json', 10, text('{}')), /login session/);
  assert.equal(check('apps/x/author/notes.md', 10, text('notes')), null);
  assert.match(check('apps/hestia/threads/t/versions/v1__Formblatt.pdf', 10, text('x')), /personal document/);
  assert.match(check('apps/x/note.md', 20, text('key sk-ant-api03-abcdefghijklmnopqrstuvwxyz')), /Anthropic/);
  assert.match(check('apps/x/a.json', 20, text('{"k":"-----BEGIN PRIVATE KEY-----"}')), /private key/);
  assert.match(check('apps/x/a.md', 30, text('IBAN DE89 3704 0044 0532 0130 00')), /IBAN/);
  assert.match(check('apps/x/big.bin', 96_000_000, text('')), /size limit/);
  assert.equal(check('apps/x/note.md', 20, text('just notes')), null);
  assert.equal(check('apps/atlas/secrets/claude.age', 500, text('age-encryption.org')), null);
  assert.equal(check('apps/foo/logo.png', 100, text('x')), null);
  assert.equal(check('apps/mnemo/Files/2026-10-05 Roadmap.pdf', 100, text('x')), null, "the brain's documents are its own business");
  assert.match(check('apps/mnemo/Core/x.md', 20, text('AKIAABCDEFGHIJKLMNOP')), /AWS/, 'but secrets are caught there too');
  assert.equal(check('apps/x/binary.dat', 10, () => Buffer.from([0, 1, 2, 3])), null);
});

const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

test('the data home keeps a flagged file out of every commit, for good, and says so', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'atlas-guard-'));
  const bare = path.join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const w = path.join(root, 'w');
  execFileSync('git', ['clone', '-q', bare, w]);
  writeFileSync(path.join(w, 'README.md'), '# d\n');
  g(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  g(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  g(w, 'push', '-q', 'origin', 'HEAD:main');
  let t = new Date('2026-12-07T10:00:00').getTime();
  const now = () => new Date(t);
  const home = createDataHome({ dir: path.join(root, 'clone'), repo: bare, stateFile: path.join(root, 'state.json'), now });
  await home.init();
  const f = home.folderFor('hestia');
  mkdirSync(path.join(f, 'threads', 't1', 'uploads'), { recursive: true });
  writeFileSync(path.join(f, 'threads', 't1', 'uploads', 'Chrome Passwords.csv'), 'url,user,password\n');
  writeFileSync(path.join(f, 'threads', 't1', 'messages.jsonl'), '{"text":"hi"}');
  writeFileSync(path.join(f, 'leak.md'), 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789');
  assert.equal(await home.tick(), 'checkpoint');
  const files = g(bare, 'ls-tree', '-r', '--name-only', 'checkpoint').split('\n');
  assert.ok(files.includes('apps/hestia/threads/t1/messages.jsonl'));
  assert.ok(!files.some((x) => /Passwords|leak\.md/.test(x)), files.join(','));
  assert.deepEqual(home.status.guard.blocked.map((b) => b.path).sort(), ['apps/hestia/leak.md', 'apps/hestia/threads/t1/uploads/Chrome Passwords.csv']);
  // The file stays on disk, and a later pass and a named save never pick it up.
  assert.ok(existsSync(path.join(f, 'threads', 't1', 'uploads', 'Chrome Passwords.csv')));
  t += 15 * 60_000;
  writeFileSync(path.join(f, 'threads', 't1', 'messages.jsonl'), '{"text":"hi again"}');
  await home.tick();
  await home.save('named');
  for (const ref of ['checkpoint', 'main']) assert.ok(!g(bare, 'ls-tree', '-r', '--name-only', ref).includes('Passwords'), ref);
  assert.equal(home.status.guard.blocked.length, 2, 'listed once');
  assert.match(readFileSync(path.join(root, 'state.json'), 'utf8'), /Chrome Passwords/, 'remembered across restarts');
});
