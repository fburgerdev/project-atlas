import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from '../server/config.js';
import * as store from '../server/store.js';
import * as repos from '../server/repos.js';
import * as ship from '../server/ship.js';
import * as runner from '../server/runner.js';
import * as talos from '../server/talos.js';
import { snapshotLegacy, importLegacy, inspectLegacy } from '../server/talos-migration.js';
import { ledger, setBuildOwner } from '../server/buildguard.js';
import { git } from '../server/git.js';
import { inspect } from '../server/buildqueue.js';

process.env.TALOS_LEGACY_EXECUTION = '1';

const repo = 'fburgerdev/project-atlas';
const cfg = { fake: true, repoBase: path.join(DATA_DIR, 'hub'), ci: { pollMs: 5, startMs: 120 }, autoMerge: true };
const remote = path.join(cfg.repoBase, repo + '.git');
const send = (id, text) => {
  store.appendMessage(id, { role: 'user', text, auto: true });
  store.updateThread(id, { state: 'working', activity: 'Implementing' });
};
const tick = () => talos.pump(send);
const get = id => talos.inventory().find(p => p.id === id);
const sha = async (dir, ref = 'HEAD') => (await git(dir, ['rev-parse', ref])).trim();
async function commit(dir, file, text) {
  await fs.writeFile(path.join(dir, file), text);
  await git(dir, ['add', file]);
  await git(dir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', file]);
  return sha(dir);
}
function approval(title, scopes, proposed = [], replaces) {
  const t = store.createThread({ title });
  const draft = talos.propose(t, { title, repo, markdown: '# ' + title + '\n\nExact plan.\n', scopes, proposed, replaces });
  runner.sendMessage(t.id, 'build');
  const p = get(t.talosLatest);
  assert.equal(p.markdown, draft.markdown);
  return p;
}
async function open(plan) {
  await repos.acquire(repo, plan.builder, { mode: 'shared' });
  const tree = await repos.openFor(plan.builder, repo);
  repos.addShip(plan.builder, repo);
  return tree;
}
const guide = { index: 'docs/architecture/README.md', page: 'docs/architecture/storage.md' };
async function prepare(plan, outcome = 'updated') {
  const reason = outcome === 'updated' ? 'Documented the shared file.' : 'The shared file still owns the same data.';
  const head = await talos.finish(plan.builder, { ...guide, outcome, reason });
  assert.equal(await talos.finish(plan.builder), head);
  assert.deepEqual(get(plan.id).architectureReview, { ...guide, outcome, reason, head });
  await repos.autoPush(plan.builder);
  repos.releaseAll(plan.builder);
  store.updateThread(plan.builder, { state: 'ready', activity: '' });
  return head;
}
const checks = head => fs.writeFile(path.join(cfg.repoBase, repo + '.checks.json'), JSON.stringify({ sha: head, conclusion: 'success' }));

test('cutover, repeated reconciliation, concurrent approvals, checked publication and recovery', async () => {
  process.env.APP_AI_FAKE_GITHUB = '1';
  // Windows can expose its temp folder under a short name and Git can
  // report the full path. Exercise two names for the same worktree on every OS.
  const realTrees = path.join(DATA_DIR, 'real-worktrees');
  cfg.worktreesDir = path.join(DATA_DIR, 'worktree-alias');
  await fs.mkdir(realTrees);
  await fs.symlink(realTrees, cfg.worktreesDir, process.platform === 'win32' ? 'junction' : 'dir');
  repos.initRepos(cfg);
  ship.initShip(cfg);
  runner.initRunner(cfg);
  await fs.mkdir(path.dirname(remote), { recursive: true });
  await git(DATA_DIR, ['init', '--bare', '-b', 'main', remote]);
  const seed = path.join(DATA_DIR, 'seed');
  await git(DATA_DIR, ['clone', remote, seed]);
  await fs.mkdir(path.join(seed, '.github/workflows'), { recursive: true });
  await commit(seed, '.github/workflows/tests.yml', 'on: push\n');
  await commit(seed, 'package.json', JSON.stringify({ scripts: { test: 'exit 1' } }));
  const base = await commit(seed, 'shared.txt', 'before\n');
  await git(seed, ['push', 'origin', 'main']);
  const { dir } = await repos.ensure(repo);
  const old = store.createThread({ title: 'Unfinished batch', kind: 'batch-builder' });
  const source = store.createThread({ title: 'Original discussion' });
  const queue = store.createThread({ title: 'Original queue', kind: 'build-queue' });
  const item = (id, props) => ({ id, title: id, brief: 'Original ' + id, source: source.id, ...props });
  const wt = repos.worktreeOf(repo, old.id);
  await fs.mkdir(path.dirname(wt), { recursive: true });
  await git(dir, ['worktree', 'add', '-b', 'legacy', wt, 'origin/main']);
  const partial = await commit(wt, 'unmerged', 'on branch only');
  await fs.writeFile(path.join(wt, 'edits'), 'keep my changes');
  store.updateThread(old.id, { batchQueue: queue.id, repo, repoBranch: 'legacy', repoMain: 'main', remerge: { at: 1 } });
  store.updateThread(queue.id, { queueRepo: repo, waitingItems: [item('waiting')], activeBatch: {
    builder: old.id, items: [item('verified', { commit: base }), item('partial', { commit: partial }), item('ambiguous')] } });
  const broken = store.createThread({ title: 'Missing builder', kind: 'build-queue' });
  store.updateThread(broken.id, { queueRepo: repo, waitingItems: [], activeBatch: { builder: 'missing', items: [item('absent')] } });
  snapshotLegacy();
  for (let i = 0; i < 3; i++) { store.reloadThreads(); importLegacy(); }
  for (const p of ledger.read().filter(x => x.status === 'reconcile')) await inspectLegacy(p);
  assert.deepEqual(ledger.read().map(p => [p.id, p.status]).sort(), [
    ['absent','reconcile'],['ambiguous','reconcile'],['partial','reconcile'],['verified','merged'],['waiting','preserved']]);
  assert.match(get('partial').evidence.changes, /edits/);
  assert.equal(await sha(wt), partial);
  assert.equal(await fs.readFile(path.join(wt,'edits'),'utf8'), 'keep my changes');
  assert.equal(store.getThread(old.id).remerge, null);
  await assert.rejects(repos.merge(old.id), /fenced/);
  assert.ok((await fs.readdir(path.join(DATA_DIR, 'talos-snapshots'))).length >= 4);
  const a = approval('Shared A',['packages/lib-ui']);
  const b = approval('Shared B',['packages/lib-ui'],[a.id]);
  const c = approval('Independent C',['apps/chronos']);
  runner.sendMessage(a.source, 'build');
  assert.equal(store.getThread(a.source).talosLatest, a.id);
  await tick();
  const A = get(a.id), C = get(c.id);
  assert.equal(get(b.id).step, 'Waiting for another plan');
  assert.equal(get(b.id).builder, undefined);
  assert.notEqual(A.builder, C.builder);
  assert.equal(A.next, 'Builder');
  const at = await open(A), ct = await open(C);
  assert.notEqual(at.dir, ct.dir);
  assert.notEqual(at.dir, dir);
  await commit(at.dir, 'shared.txt', 'A\n');
  await commit(ct.dir, 'shared.txt', 'C\n');
  assert.doesNotMatch(await inspect(repo), /docs\/architecture/);
  assert.equal((await inspect(repo, 'shared.txt')).trim(), 'before');
  await assert.rejects(talos.finish(A.builder), /Review the architecture/);
  for (const tree of [at, ct]) {
    await fs.mkdir(path.join(tree.dir, 'docs/architecture'), { recursive: true });
    await commit(tree.dir, 'README.md', '[Architecture](docs/architecture/README.md)');
    await commit(tree.dir, guide.index, '# Architecture\n\n[Storage](storage.md)');
    await commit(tree.dir, guide.page, '# Storage\n\n[Shared state](../../shared.txt) holds the shared value.');
  }
  const testedA = await prepare(A);
  await checks(testedA);
  await ship.afterTurn(A.builder);
  assert.equal(await sha(remote,'main'), testedA, JSON.stringify(store.getThread(A.builder).held));
  await tick(); await tick();
  assert.equal(get(a.id).evidence.merge.commit, testedA);
  assert.match(await inspect(repo, 'README.md'), /docs\/architecture\/README.md/);
  assert.match(await inspect(repo, guide.index), /storage.md/);
  assert.match(await inspect(repo, guide.page), /shared.txt/);
  const B = get(b.id);
  const bt = await open(B);
  assert.equal(await sha(bt.dir), testedA);
  repos.releaseAll(B.builder);
  const originalMarkdown = B.markdown;
  talos.report(B.builder, 'decision', 'Choose migration date', 'Tested both dates. Production freeze needs Florian.');
  store.updateThread(B.builder, { state: 'ready' });
  await tick();
  assert.equal(store.getThread(B.source).talosWaiting, false);
  const d = approval('Depends on B',['other'],[b.id]);
  const replacement = approval('Replacement B',['packages/lib-ui'],[],b.id);
  assert.equal(get(b.id).replacedBy, replacement.id);
  assert.equal(get(b.id).markdown, originalMarkdown);
  assert.equal(get(d.id).next, 'Florian');
  talos.action(d.id, 'confirm', b.id);
  assert.deepEqual(get(d.id).dependencies, [replacement.id]);
  await prepare(C);
  await ship.afterTurn(C.builder);
  const held = store.getThread(C.builder).held;
  assert.equal(held.kind, 'merge');
  assert.match(held.reason, /clash/);
  assert.equal(store.getThread(C.source).talosWaiting, true);
  // The accountable builder resolves the conflict in its original worktree.
  store.updateThread(C.builder, { state: 'working', held: null, activity: 'Resolving conflict' });
  await open(C);
  await assert.rejects(git(ct.dir, ['merge', 'origin/main']));
  await commit(ct.dir, 'shared.txt', 'A and C\n');
  await assert.rejects(talos.finish(C.builder), /Review the architecture/);
  assert.throws(() => talos.candidate(store.getThread(C.builder), {head: testedA}), /new architecture review/);
  const testedC = await prepare(C, 'unchanged');
  await checks(testedC);
  await ship.afterTurn(C.builder);
  await tick(); await tick();
  assert.equal(get(C.id).evidence.merge.commit, testedC);
  const stuck = get(replacement.id);
  store.updateThread(stuck.builder, { state: 'ready', error: 'Test fixture unavailable after two repairs.' });
  await tick(); await tick();
  assert.equal(get(stuck.id).status, 'stuck');
  store.reloadThreads();
  await tick(); await tick();
  for (const [plan, term] of [[A, /Verified merge/], [C, /Verified merge/], [stuck, /two repairs/]]) {
    assert.equal(store.readMessages(plan.source).filter(m => m.event && term.test(m.text)).length, 1);
  }
  assert.equal(await fs.readFile(path.join(wt,'edits'),'utf8'), 'keep my changes');
  setBuildOwner(() => false);
  assert.throws(() => talos.action('waiting','resume'), /owner/);
  setBuildOwner(() => true);
  assert.equal(talos.action('waiting','resume').status,'queued');
});
