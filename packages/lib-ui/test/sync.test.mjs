import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLibUi } from '../sync.mjs';

const SHA = 'a'.repeat(40), SHA2 = 'b'.repeat(40);
const GOOD = { 'tokens.css': ':root { --amber: #f5b75c; }', 'components.css': '.ui { color: red; }', 'tokens.json': '{"palette":{}}' };

function setup(answers) {
  const dir = mkdtempSync(path.join(tmpdir(), 'libui-'));
  const bundled = path.join(dir, 'bundled'), cache = path.join(dir, 'cache');
  mkdirSync(bundled);
  for (const [n, b] of Object.entries(GOOD)) writeFileSync(path.join(bundled, n), 'bundled ' + b);
  const calls = [];
  const gh = async (args) => {
    calls.push(args[0]);
    const a = answers(args[0]);
    if (a instanceof Error) throw a;
    return a;
  };
  return { bundled, cache, calls, libUi: createLibUi({ bundled, cache, gh }) };
}

test('serves the bundled copy until a check has filled the cache', async () => {
  const { libUi, bundled } = setup(() => new Error('offline'));
  assert.equal(libUi.path('tokens.css'), path.join(bundled, 'tokens.css'));
  assert.equal(await libUi.refresh(), 'offline');
  assert.equal(libUi.path('tokens.css'), path.join(bundled, 'tokens.css'));
  assert.equal(libUi.path('../secrets'), null);
});

test('a new commit is fetched into the cache and served from then on', async () => {
  const { libUi, cache } = setup((p) => (p.endsWith('commits/main') ? SHA + '\n' : GOOD[p.split('?')[0].split('/').pop()]));
  assert.equal(await libUi.refresh(), 'updated');
  assert.equal(libUi.path('components.css'), path.join(cache, 'components.css'));
  assert.equal(readFileSync(path.join(cache, 'components.css'), 'utf8'), GOOD['components.css']);
  assert.equal(await libUi.refresh(), 'current');
});

test('the same commit costs one request and fetches nothing', async () => {
  const { libUi, calls } = setup((p) => (p.endsWith('commits/main') ? SHA : GOOD[p.split('?')[0].split('/').pop()]));
  await libUi.refresh();
  calls.length = 0;
  assert.equal(await libUi.refresh(), 'current');
  assert.deepEqual(calls, ['repos/fburgerdev/project-atlas/commits/main']);
});

test('a file that looks wrong leaves the old copy whole', async () => {
  let sha = SHA;
  const { libUi, cache } = setup((p) => {
    if (p.endsWith('commits/main')) return sha;
    const n = p.split('?')[0].split('/').pop();
    return sha === SHA2 && n === 'components.css' ? '<html>error</html>' : GOOD[n];
  });
  await libUi.refresh();
  sha = SHA2;
  assert.equal(await libUi.refresh(), 'offline');
  assert.equal(readFileSync(path.join(cache, '.sha'), 'utf8').trim(), SHA);
  assert.ok(!readdirSync(cache).some((f) => f.endsWith('.tmp')));
});

test('afterBoot waits before it asks GitHub', async () => {
  const { libUi, calls } = setup(() => new Error('offline'));
  const keepAlive = setTimeout(() => {}, 2000); // afterBoot's own timer never holds an app open
  const done = libUi.afterBoot(50);
  assert.equal(calls.length, 0);
  assert.equal(await done, 'offline');
  clearTimeout(keepAlive);
  assert.equal(calls.length, 1);
  assert.ok(!existsSync(path.join(libUi.path('tokens.css'), '..', '.sha')));
});

test('lib-ui is read from its folder in project-atlas', async () => {
  const { libUi, calls } = setup((p) => (p.endsWith('commits/main') ? SHA : GOOD[p.split('?')[0].split('/').pop()]));
  await libUi.refresh();
  assert.ok(calls.includes(`repos/fburgerdev/project-atlas/contents/packages/lib-ui/tokens.css?ref=${SHA}`));
});
