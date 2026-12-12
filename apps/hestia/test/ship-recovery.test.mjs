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
  await ship.afterTurn(thread.id);
  assert.equal((await git(remote, ['rev-parse', 'main'])).trim(), sha);
  assert.ok(!store.getThread(thread.id).repoBranch);
  assert.deepEqual(store.getThread(thread.id).repoShip, []);

  const pending = saved('claude/not-pushed');
  await ship.afterTurn(pending.id);
  assert.deepEqual(store.getThread(pending.id).repoShip, [repo]);
  assert.match(store.readMessages(pending.id).at(-1).text, /previous device/);
  assert.equal((await git(remote, ['rev-parse', 'main'])).trim(), sha);
});
