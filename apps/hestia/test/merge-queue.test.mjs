import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git } from '../server/git.js';
import { publishChecked, withMergeLock } from '../server/repos.js';

test('a busy main allows a stack merge while the next main merge waits', async () => {
  const repo = 'fburgerdev/project-atlas';
  const order = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = withMergeLock(repo, 'main', async () => {
    order.push('first');
    await gate;
    throw new Error('test failure');
  });
  const failed = assert.rejects(first, /test failure/);
  const second = withMergeLock(repo, 'main', () => order.push('second'));
  await withMergeLock(repo, 'stack/feature', () => order.push('stack'));
  assert.deepEqual(order, ['first', 'stack']);
  release();
  await Promise.all([failed, second]);
  assert.deepEqual(order, ['first', 'stack', 'second']);
});

test('publication refuses a moved target or source and promotes the exact tested head', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-checked-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const remote = path.join(dir, 'remote.git');
  await git(dir, ['init', '--bare', remote]);
  await git(dir, ['init', '-b', 'main']);
  await git(dir, ['remote', 'add', 'origin', remote]);
  const commit = async name => {
    await git(dir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', name]);
    return (await git(dir, ['rev-parse', 'HEAD'])).trim();
  };
  const tip = await commit('target');
  const head = await commit('tested');
  const newer = await commit('later');
  const candidate = { base: 'stack/example', tip, head };
  const target = 'refs/heads/stack/example';
  const source = 'refs/heads/topic';
  await git(dir, ['push', 'origin', `${newer}:${target}`, `${head}:${source}`]);
  await assert.rejects(publishChecked(dir, 'topic', candidate));
  assert.equal((await git(remote, ['rev-parse', source])).trim(), head);
  await git(remote, ['update-ref', target, tip]);
  await git(remote, ['update-ref', source, newer]);
  await assert.rejects(publishChecked(dir, 'topic', candidate));
  assert.equal((await git(remote, ['rev-parse', target])).trim(), tip);
  await git(remote, ['update-ref', source, head]);
  await publishChecked(dir, 'topic', candidate);
  assert.equal((await git(remote, ['rev-parse', target])).trim(), head);
  await assert.rejects(git(remote, ['rev-parse', '--verify', source]));
});
