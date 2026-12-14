import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { freePort, until } from './helpers.mjs';
import { git } from '../server/git.js';

test('retired builds stay frozen across restart while the source exports and revises a Codex plan', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'talos-retirement-'));
  const root = fileURLToPath(new URL('../', import.meta.url));
  const data = process.env.APP_AI_DATA = path.join(temp, 'data');
  delete process.env.TALOS_LEGACY_EXECUTION;
  const store = await import('../server/store.js');
  const { ledger, ownsBuilds, fenced, setBuildOwner } = await import('../server/buildguard.js');
  const repos = await import('../server/repos.js');
  const talos = await import('../server/talos.js');
  const ship = await import('../server/ship.js');
  const repo = 'fburgerdev/project-atlas';
  const hub = path.join(temp, 'hub');
  const remote = path.join(hub, repo + '.git');
  const worktreesDir = path.join(temp, 'worktrees');
  let child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  t.after(async () => { await stop(); await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 }); });

  const seed = path.join(temp, 'seed');
  await git(temp, ['init', '-b', 'main', seed]);
  await fs.writeFile(path.join(seed, 'entry.mjs'), 'export const offset = 0;\n');
  await git(seed, ['add', 'entry.mjs']);
  const commit = message => ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', message];
  await git(seed, commit('Clock'));
  await fs.mkdir(path.dirname(remote), { recursive: true });
  await git(temp, ['clone', '--bare', seed, remote]);
  const main = (await git(remote, ['rev-parse', 'main'])).trim();
  const worktree = path.join(worktreesDir, 'old-builder');
  await git(seed, ['worktree', 'add', '-b', 'talos/stuck', worktree, 'main']);
  await fs.writeFile(path.join(worktree, 'entry.mjs'), 'export const offset = 1;\n');
  await git(worktree, ['add', 'entry.mjs']);
  await git(worktree, commit('Unpublished builder commit'));
  const head = (await git(worktree, ['rev-parse', 'HEAD'])).trim();
  await fs.writeFile(path.join(worktree, 'in-progress.txt'), 'Keep this file');

  const source = store.createThread({ title: 'Planning', fields: { repo, talosWaiting: true, talosLatest: 'stuck',
    talosDraft: { id: 'draft', repo, title: 'Old draft', markdown: '# Saved draft' } } });
  const builder = store.createThread({ title: 'Stuck builder', fields: { repo, talosPlan: 'stuck', repoBranch: 'talos/stuck',
    repoMain: 'main', talosHead: head, state: 'ready', remerge: { at: 1 } } });
  const worker = store.createThread({ title: 'Stuck worker', fields: { repo, stackOf: builder.id } });
  store.appendMessage(builder.id, { role: 'assistant', parts: [{ type: 'text', text: 'Partial work' }] });
  ledger.change(plans => plans.push(
    { id: 'stuck', source: source.id, builder: builder.id, repo, title: 'Stuck', markdown: '# Saved original', status: 'stuck',
      step: 'Builder got stuck', branch: 'talos/stuck', dependencies: [], activity: [{ step: 'Started', at: 1 }] },
    { id: 'queued', repo, title: 'Dependent', markdown: '# Saved dependent', status: 'queued', dependencies: ['stuck'], activity: [] },
  ));
  const olderQueue = store.createThread({ title: 'Old batch queue', kind: 'build-queue',
    fields: { queueRepo: repo, waitingItems: [{ id: 'old', title: 'Legacy queue item', brief: '# Old queue text' }] } });
  const saved = ledger.read();
  const port = await freePort();
  await fs.writeFile(path.join(data, 'config.json'), JSON.stringify({ port, brainRepo: seed, dataRepo: '', repoBase: hub,
    cards: { auto: false }, repair: { enabled: false }, worktreesDir }));
  const base = 'http://127.0.0.1:' + port;
  const post = (route, body = {}) => fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const thread = async id => (await (await fetch(base + '/api/threads/' + id)).json());
  async function start() {
    child = spawn(process.execPath, ['server/index.js'], { cwd: root, stdio: 'ignore',
      env: { ...process.env, APP_AI_FAKE: '1', APP_AI_FAKE_SPEED: '0.04' } });
    await until(async () => {
      const state = await (await fetch(base + '/api/state')).json();
      return state.brain?.brain?.ready && state.brain.brain.refreshedAt && state;
    }, 'Hestia is ready');
  }
  async function exportVersion(version, request) {
    const message = await post('/api/threads/' + source.id + '/messages', { text: request });
    assert.equal(message.status, 200);
    const current = await until(async () => {
      const view = await thread(source.id);
      return view.thread.state === 'ready' && view.artifacts[0]?.versions.length === version && view;
    }, 'Hestia saves the Markdown revision');
    assert.ok(!current.thread.repoBranch, 'planning uses a read-only checkout');
    assert.deepEqual(current.thread.repoShip || [], []);
    assert.deepEqual(current.artifacts.map(a => a.name), ['clock-plan.md']);
    assert.ok(current.messages.some(m => m.parts?.some(p => p.type === 'artifact' && p.name === 'clock-plan.md' && p.v === version)));
    const artifact = await fetch(base + '/api/threads/' + source.id + '/artifact?name=clock-plan.md&v=' + version);
    assert.equal(artifact.status, 200);
    return artifact.text();
  }
  await start();
  const first = await exportVersion(1, 'PLAN-EXPORT-TEST Please plan the clock change.');
  assert.ok(first.startsWith('# Implement the clock in fburgerdev/project-atlas'));
  for (const section of ['timeline needs', 'Start in entry.mjs', 'Keep the existing clock API', 'Accept offsets', 'Run the clock tests']) {
    assert.ok(first.includes(section), section);
  }
  assert.ok(first.endsWith('Check the local clock offset.  \r\n'));
  await stop();
  await start();
  const second = await exportVersion(2, 'PLAN-EXPORT-TEST Revise the same plan to check both offsets.');
  assert.equal(second, first.replace('Check the local clock offset.', 'Check both clock offsets.'));

  for (const route of ['/api/sync/talos?passive=0', '/api/sync/talos?passive=1', '/api/talos/policy',
    '/api/talos/plans/stuck/answer', '/api/talos/plans/stuck/merge', '/api/talos/plans/queued/delete']) {
    assert.equal((await post(route, { answer: 'Resume work' })).status, 410, route);
  }
  assert.equal((await post('/api/sync/lease?release=1')).status, 200);
  assert.equal((await post('/api/threads/' + builder.id + '/repo/merge')).status, 409);
  const oldShortcut = await post('/api/threads/' + source.id + '/messages', { text: 'build' });
  assert.equal(oldShortcut.status, 200);
  assert.equal((await oldShortcut.json()).thread.talosLatest, 'stuck');

  const inventory = await (await fetch(base + '/api/talos/plans')).json();
  assert.equal(inventory.retired, true);
  assert.equal(inventory.owner, false);
  assert.deepEqual(inventory.plans.map(p => [p.id, p.status, p.markdown]), [
    ['draft','draft','# Saved draft'], ['stuck','stuck','# Saved original'], ['queued','queued','# Saved dependent'],
    ['old','preserved','# Old queue text'],
  ]);
  assert.match((await thread(builder.id)).messages[0].parts[0].text, /Partial work/);
  assert.equal((await fetch(base + '/talos/')).status, 200);
  const oldMeta = JSON.parse(await fs.readFile(path.join(data, 'threads', olderQueue.id, 'thread.json'), 'utf8'));
  assert.deepEqual(oldMeta.waitingItems, olderQueue.waitingItems);
  // A retired plan must not prevent its user from removing the inbox chat.
  const removed = await fetch(base + '/api/threads/' + source.id, {
    method:'DELETE', headers:{'Content-Type':'application/json'}, body:'{}',
  });
  assert.equal(removed.status,200);
  assert.equal((await fetch(base + '/api/threads/' + source.id)).status,404);
  await stop();

  setBuildOwner(() => true);
  assert.equal(ownsBuilds(), false);
  assert.ok(fenced(worker));
  assert.throws(() => talos.approve(source), /retired/);
  await assert.rejects(talos.finish(builder.id), /retired/);
  assert.throws(() => talos.candidate(builder, {}), /retired/);
  await talos.pump(() => assert.fail('A retired plan dispatched'));
  await ship.afterTurn(builder.id);
  repos.initRepos({ fake: true, repoBase: hub, worktreesDir });
  assert.equal(await repos.autoPush(builder.id), false);
  assert.equal((await git(remote, ['rev-parse', 'main'])).trim(), main);

  // A separate Codex session publishes a decision while the old builder remains stuck.
  const { inspect } = await import('../server/buildqueue.js');
  const decision = 'docs/vision.md';
  assert.equal((await inspect(repo, 'entry.mjs')).trim(), 'export const offset = 0;');
  await fs.mkdir(path.join(seed, 'docs'));
  await fs.writeFile(path.join(seed, decision), 'Show both offsets.\n');
  await git(seed, ['add', decision]);
  await git(seed, commit('Record the clock decision before implementation'));
  await git(seed, ['push', remote, 'main']);
  assert.equal((await inspect(repo, decision)).trim(), 'Show both offsets.');
  assert.equal((await inspect(repo, 'entry.mjs')).trim(), 'export const offset = 0;');
  assert.deepEqual(ledger.read(), saved);
  assert.equal((await git(worktree, ['rev-parse', 'HEAD'])).trim(), head);
  assert.equal(await fs.readFile(path.join(worktree, 'in-progress.txt'), 'utf8'), 'Keep this file');
});

test('Claude and Codex both expose read-only inspection and direct work without Talos submission tools', async () => {
  const { buildAppServer } = await import('../server/apptools.js');
  const { toSdkServers } = await import('../server/providers/claude.js');
  const { toDynamicTools } = await import('../server/providers/codexthread.js');
  const app = await buildAppServer({ repoTools: { inspect: args => args.file, plans: () => [], handoff: () => assert.fail() } });
  const claude = await toSdkServers({ app });
  const codex = toDynamicTools({ app });
  for (const names of [Object.keys(claude.app.instance._registeredTools), codex.specs[0].tools.map(tool => tool.name)]) {
    assert.ok(names.includes('inspect_build_repo'));
    assert.ok(names.includes('open_repo'));
    for (const name of ['implement_markdown', 'propose_plan', 'queue_build', 'finish_plan', 'build_progress']) {
      assert.ok(!names.includes(name), name);
    }
  }
  const result = await codex.handlers.get('app/inspect_build_repo')({ file: 'entry.mjs' });
  assert.equal(result.content[0].text, 'entry.mjs');
});
