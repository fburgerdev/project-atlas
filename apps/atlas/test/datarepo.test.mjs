import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStore } from '../datarepo.mjs';

const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

test('a transient Windows registry lock keeps the old file readable until replacement', { skip: process.platform !== 'win32' }, async t => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'atlas-registry-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = createStore({ dataDir: dir, repo: '', seedFile: seed });
  await store.init();
  const original = await store.read();
  const rename = fs.rename;
  let attempts = 0;
  t.mock.method(fs, 'rename', async (from, to) => {
    assert.deepEqual(await store.read(), original);
    if (++attempts === 1) throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
    await rename(from, to);
  });
  await store.write({ revision: 2 });
  assert.equal(attempts, 2);
  assert.deepEqual(await store.read(), { revision: 2 });
});

function remote() {
  const root = mkdtempSync(path.join(tmpdir(), 'atlas-data-'));
  const bare = path.join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const seedWork = path.join(root, 'w');
  execFileSync('git', ['clone', '-q', bare, seedWork]);
  writeFileSync(path.join(seedWork, 'README.md'), '# data-atlas\n');
  g(seedWork, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  g(seedWork, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  g(seedWork, 'push', '-q', 'origin', 'HEAD:main');
  return { root, bare };
}

const seed = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'seed', 'registry.json');

test('the first start takes over the local registry, and changes reach another Atlas', async () => {
  const { root, bare } = remote();
  const a = path.join(root, 'a');
  execFileSync('node', ['-e', `require('fs').mkdirSync(${JSON.stringify(a)})`]);
  const local = JSON.parse(readFileSync(seed, 'utf8'));
  local.deviceNames.pi = 'My Pi';
  writeFileSync(path.join(a, 'registry.json'), JSON.stringify(local));

  const one = createStore({ dataDir: a, repo: bare, seedFile: seed });
  await one.init();
  assert.equal(one.status.mode, 'git');
  assert.equal((await one.read()).deviceNames.pi, 'My Pi');

  const b = path.join(root, 'b');
  const two = createStore({ dataDir: b, repo: bare, seedFile: seed });
  execFileSync('node', ['-e', `require('fs').mkdirSync(${JSON.stringify(b)})`]);
  await two.init();
  assert.equal((await two.read()).deviceNames.pi, 'My Pi', 'the second Atlas sees what the first pushed');

  const reg = await two.read();
  reg.deviceSsh = { pi: 'pi' };
  await two.write(reg, 'atlas: ssh for the pi');
  await one.pull();
  assert.deepEqual((await one.read()).deviceSsh, { pi: 'pi' });
  assert.match(g(path.join(b, 'data-atlas'), 'log', '-1', '--format=%s'), /ssh for the pi/);
});

test('without a reachable repo it works on the local file', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'atlas-local-'));
  const s = createStore({ dataDir: dir, repo: path.join(dir, 'missing.git'), seedFile: seed });
  await s.init();
  assert.equal(s.status.mode, 'local');
  assert.ok(existsSync(path.join(dir, 'registry.json')));
  const reg = await s.read();
  reg.places = [];
  await s.write(reg);
  assert.deepEqual((await s.read()).places, []);
});

test('other files (credentials) are committed and removed in the repo', async () => {
  const { root, bare } = remote();
  const a = path.join(root, 'c');
  execFileSync('node', ['-e', `require('fs').mkdirSync(${JSON.stringify(a)})`]);
  const s = createStore({ dataDir: a, repo: bare, seedFile: seed });
  await s.init();
  await s.writeText('secrets/claude.age', 'ENCRYPTED', 'atlas: key stored');
  assert.equal(await s.readText('secrets/claude.age'), 'ENCRYPTED');
  assert.match(g(path.join(a, 'data-atlas'), 'log', '-1', '--format=%s'), /key stored/);
  await s.remove('secrets/claude.age', 'atlas: key removed');
  assert.equal(await s.readText('secrets/claude.age'), null);
  assert.equal(g(path.join(a, 'data-atlas'), 'ls-files', 'secrets'), '');
  await assert.rejects(() => s.writeText('../escape', 'x', 'm'));
});
