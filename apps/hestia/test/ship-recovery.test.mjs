import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git } from '../server/git.js';

test('a new device can publish a pushed branch and keeps missing work pending', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'hestia-ship-recovery-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true, maxRetries: 5 }));
  process.env.APP_AI_DATA = path.join(temp, 'hub-data');
  process.env.APP_AI_FAKE_GITHUB = '1';
  delete process.env.TALOS_LEGACY_EXECUTION;
  const store = await import('../server/store.js');
  const repos = await import('../server/repos.js');
  const ship = await import('../server/ship.js');
  const repo = 'fburgerdev/project-atlas';
  const hub = path.join(temp, 'fake-github');
  const remote = path.join(hub, repo + '.git');
  const seed = path.join(temp, 'laptop');
  const branch = 'claude/from-laptop';
  const commit = async message => {
    await git(seed, ['add', '.']);
    await git(seed, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', message]);
  };

  await git(temp, ['init', '-b', 'main', seed]);
  await fs.mkdir(path.join(seed, '.github/workflows'), { recursive: true });
  await fs.writeFile(path.join(seed, '.github/workflows/tests.yml'), 'on: push\n');
  await fs.writeFile(path.join(seed, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(1)"' } }));
  await commit('First version');
  await fs.mkdir(path.dirname(remote), { recursive: true });
  await git(temp, ['clone', '--bare', seed, remote]);
  await fs.writeFile(path.join(seed, 'feature.md'), 'Updated on laptop\n');
  await commit('Work on laptop');
  await git(seed, ['push', remote, 'HEAD:refs/heads/' + branch]);
  const sha = (await git(seed, ['rev-parse', 'HEAD'])).trim();
  await fs.writeFile(path.join(hub, repo + '.checks.json'), JSON.stringify({ sha, conclusion: 'success' }));

  const config = { fake: true, repoBase: hub, ci: { startMs: 1500, pollMs: 5 } };
  repos.initRepos(config);
  ship.initShip(config);
  const saved = repoBranch => store.createThread({ title: 'From laptop', fields: {
    repo, repoBranch, repoMain: 'main', repoShip: [repo], state: 'ready',
  } });
  const thread = saved(branch);
  assert.equal((await repos.status(thread.id)).unavailableBranch, branch);
  await ship.afterTurn(thread.id);
  assert.equal((await git(remote, ['rev-parse', 'main'])).trim(), sha);
  assert.ok(!store.getThread(thread.id).repoBranch);
  assert.deepEqual(store.getThread(thread.id).repoShip, []);

  const pending = saved('claude/not-pushed');
  await ship.afterTurn(pending.id);
  assert.deepEqual(store.getThread(pending.id).repoShip, [repo]);
  assert.match(store.readMessages(pending.id).at(-1).text, /previous device/);
  assert.equal((await repos.status(pending.id)).unavailableBranch, pending.repoBranch);
  await repos.acquire(repo, pending.id);
  try {
    await assert.rejects(repos.openFor(pending.id, repo), /previous device/);
  } finally { repos.release(repo, pending.id); }
  assert.equal((await git(remote, ['rev-parse', 'main'])).trim(), sha);

  // The receiving device still has an old branch that is already in main.
  // Shipping must fetch and test the newer work instead of dropping the queue.
  const dir = repos.dirOf(repo);
  const resumed = saved('claude/resumed');
  await git(dir, ['branch', resumed.repoBranch, sha]);
  await fs.writeFile(path.join(seed, 'next.md'), 'Second turn on laptop\n');
  await commit('Second turn');
  await git(seed, ['push', remote, 'HEAD:refs/heads/' + resumed.repoBranch]);
  const next = (await git(seed, ['rev-parse', 'HEAD'])).trim();
  await fs.writeFile(path.join(hub, repo + '.checks.json'), JSON.stringify({ sha: next, conclusion: 'success' }));
  // A stale local branch cannot prove publication while origin is offline.
  await git(dir, ['remote', 'set-url', 'origin', path.join(temp, 'offline.git')]);
  await ship.afterTurn(resumed.id);
  assert.deepEqual(store.getThread(resumed.id).repoShip, [repo]);
  await git(dir, ['remote', 'set-url', 'origin', remote]);
  await assert.rejects(repos.merge(resumed.id), /pushed branch has changes/);
  assert.equal((await git(remote, ['rev-parse', resumed.repoBranch])).trim(), next);
  await ship.afterTurn(resumed.id);
  assert.equal((await git(remote, ['rev-parse', 'main'])).trim(), next);
  assert.deepEqual(store.getThread(resumed.id).repoShip, []);

  // Neither copy contains the other. Keep both, along with the pending turn.
  const conflict = saved('claude/conflict');
  await git(dir, ['branch', conflict.repoBranch, next]);
  await git(seed, ['checkout', '-b', 'independent', sha]);
  await fs.writeFile(path.join(seed, 'other.md'), 'Concurrent change\n');
  await commit('Independent work');
  await git(seed, ['push', remote, 'HEAD:refs/heads/' + conflict.repoBranch]);
  const other = (await git(seed, ['rev-parse', 'HEAD'])).trim();
  await ship.afterTurn(conflict.id);
  assert.equal((await git(dir, ['rev-parse', conflict.repoBranch])).trim(), next);
  assert.equal((await git(remote, ['rev-parse', conflict.repoBranch])).trim(), other);
  assert.deepEqual(store.getThread(conflict.id).repoShip, [repo]);
  assert.match(store.readMessages(conflict.id).at(-1).text, /diverged/);

  // A directory left over from an interrupted checkout can be the only copy.
  const orphan = store.createThread({ title: 'Orphan', fields: { repo } });
  const wt = repos.worktreeOf(repo, orphan.id);
  await fs.mkdir(wt, { recursive: true });
  await fs.writeFile(path.join(wt, '.git'), 'gitdir: missing\n');
  await fs.writeFile(path.join(wt, 'local.txt'), 'unsaved');
  await repos.acquire(repo, orphan.id);
  try { await assert.rejects(repos.openFor(orphan.id, repo), /unregistered worktree/); }
  finally { repos.release(repo, orphan.id); }
  await assert.rejects(repos.dropWorktree(repo, orphan.id), /unregistered worktree/);
  assert.equal(await fs.readFile(path.join(wt, 'local.txt'), 'utf8'), 'unsaved');

  const brokenRepo = 'fburgerdev/interrupted';
  await fs.mkdir(repos.dirOf(brokenRepo), { recursive: true });
  const draft = path.join(repos.dirOf(brokenRepo), 'draft.txt');
  await fs.writeFile(draft, 'only copy');
  await assert.rejects(repos.ensure(brokenRepo));
  assert.equal(await fs.readFile(draft, 'utf8'), 'only copy');
});
