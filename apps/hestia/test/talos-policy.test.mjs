import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, loadConfig } from '../server/config.js';
import { effectivePolicy, mergePolicy, updatePolicy } from '../server/talos-policy.js';
import { ledger, setBuildOwner } from '../server/buildguard.js';
import { git } from '../server/git.js';
import * as store from '../server/store.js';
import * as repos from '../server/repos.js';
import * as talos from '../server/talos.js';
import * as ship from '../server/ship.js';
import { until } from './helpers.mjs';

process.env.TALOS_LEGACY_EXECUTION = '1';

test('Talos starts automatic, persists overrides across reload and checks the owner', async () => {
  const repo = 'Example/Repo';
  assert.deepEqual(mergePolicy(), { default: 'auto', overrides: {} });
  updatePolicy({ repo, mode: 'manual' });
  assert.equal(effectivePolicy(repo.toLowerCase()), 'manual');
  updatePolicy({ mode: 'manual' });
  updatePolicy({ repo, mode: 'auto' });
  const reload = await import('../server/talos-policy.js?restart');
  assert.equal(reload.effectivePolicy(repo), 'auto');
  assert.equal(reload.effectivePolicy('other/repo'), 'manual');
  updatePolicy({ repo, mode: 'inherit' });
  assert.equal(effectivePolicy(repo), 'manual');
  setBuildOwner(() => false);
  try { assert.throws(() => updatePolicy({ mode: 'auto' }), /owner/); }
  finally { setBuildOwner(() => true); }
  updatePolicy({ mode: 'auto' });
});

for (const scenario of ['manual', 'change to auto', 'change during CI', 'failed checks']) {
  test('publication with ' + scenario, async () => {
    const name = scenario.replaceAll(' ', '-');
    const repo = 'example/' + name;
    const config = { ...loadConfig(), fake: true, autoMerge: false, ci: { pollMs: 40, startMs: 10000 }, repoBase: path.join(DATA_DIR, 'remotes') };
    process.env.APP_AI_FAKE_GITHUB = '1';
    repos.initRepos(config);
    ship.initShip(config);
    const remote = path.join(config.repoBase, repo + '.git');
    await fs.mkdir(path.dirname(remote), { recursive: true });
    await git(DATA_DIR, ['init', '--bare', '-b', 'main', remote]);
    const seed = path.join(DATA_DIR, 'seed-' + name);
    await git(DATA_DIR, ['init', '-b', 'main', seed]);
    const commit = (dir, msg) => git(dir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', msg]);
    await commit(seed, 'base');
    await git(seed, ['push', remote, 'main']);
    const tip = (await git(seed, ['rev-parse', 'HEAD'])).trim();
    const b = store.createThread({ title: name, fields: { repo, talosPlan: name } });
    ledger.change(plans => plans.push({ id: name, repo, status: 'building', builder: b.id,
      dependencies: [], activity: [], dispatched: true, step: 'Building' }));
    store.appendMessage(b.id, { role: 'user', text: 'Build.' });
    await repos.acquire(repo, b.id);
    const { dir } = await repos.openFor(b.id, repo);
    await fs.writeFile(path.join(dir, 'architecture.md'), '# Architecture');
    await git(dir, ['add', 'architecture.md']);
    if (scenario === 'change during CI') {
      await fs.mkdir(path.join(dir, '.github', 'workflows'), { recursive: true });
      await fs.writeFile(path.join(dir, '.github', 'workflows', 'tests.yml'), 'name: Test\n');
      await git(dir, ['add', '.github']);
    }
    if (scenario === 'failed checks') {
      await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({scripts:{test:'exit 1'}}));
      await git(dir, ['add', 'package.json']);
    }
    await commit(dir, 'implementation');
    const head = await talos.finish(b.id, { outcome: 'updated', index: 'architecture.md', page: 'architecture.md', reason: 'Describes the change' });
    repos.release(repo, b.id);
    if (scenario === 'change during CI') {
      const shipping = ship.afterTurn(b.id);
      await until(() => ledger.read().find(p => p.id === name)?.step === 'Waiting for CI', 'GitHub checks start');
      updatePolicy({ repo, mode: 'manual' });
      await fs.writeFile(path.join(config.repoBase, repo + '.checks.json'), JSON.stringify({ conclusion: 'success', sha: head }));
      await shipping;
      assert.equal((await git(remote, ['rev-parse', 'main'])).trim(), tip);
    }
    updatePolicy({ repo, mode: 'manual' });
    await ship.afterTurn(b.id);
    const pump = () => talos.pump(() => assert.fail('Unexpected builder dispatch'));
    await pump();
    assert.equal(talos.inventory().find(p => p.id === name).canMerge, true);
    assert.equal((await git(remote, ['rev-parse','main'])).trim(), tip);
    if (scenario === 'change to auto') {
      updatePolicy({ repo, mode: 'inherit' });
      await pump();
    } else {
      assert.deepEqual(talos.action(name, 'merge'), { accepted: true });
      assert.deepEqual(talos.action(name, 'merge'), { accepted: true });
    }
    await until(() => !ship.isShipping(b.id), 'publisher finishes');
    const target = (await git(remote, ['rev-parse','main'])).trim();
    if (scenario === 'failed checks') {
      assert.equal(target, tip);
      assert.ok(store.getThread(b.id).talosStop);
    } else {
      assert.equal(target, head, store.getThread(b.id).talosStop);
      await pump();
      const p = ledger.read().find(p => p.id === name);
      assert.equal(p.status, 'merged');
      assert.equal(p.evidence.merge.commit, head);
      assert.equal(p.activity.filter(a => a.step === 'Publishing tested commit').length, 1);
    }
  });
}
