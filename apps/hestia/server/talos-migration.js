import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DATA_DIR, THREADS_DIR } from './config.js';
import * as store from './store.js';
import * as repos from './repos.js';
import { git } from './git.js';
import { ledger, ownsBuilds } from './buildguard.js';
import { record } from '../../talos/plans.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const folder = path.join(DATA_DIR, 'talos-snapshots');

// Capture the exact pre-recovery bytes, including held and interrupted prompts.
// Content addressing also captures queues arriving later from the other device.
export function snapshotLegacy() {
  if (!fs.existsSync(THREADS_DIR)) return;
  const files = new Map();
  for (const id of fs.readdirSync(THREADS_DIR)) {
    const file = path.join(THREADS_DIR, id, 'thread.json');
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    let thread;
    try { thread = JSON.parse(raw); } catch { thread = {}; }
    files.set(id, { raw, thread });
  }
  const ids = new Set();
  for (const [id, {thread}] of files) {
    if (thread.kind === 'batch-builder' && !thread.talosRetired) ids.add(id);
    if (thread.kind !== 'build-queue' || (!thread.waitingItems?.length && !thread.activeBatch)) continue;
    ids.add(id);
    ids.add(thread.activeBatch?.builder);
    for (const item of [...thread.waitingItems || [], ...thread.activeBatch?.items || []]) ids.add(item.source);
  }
  for (const id of ids) {
    if (!files.has(id)) continue;
    const messages = path.join(THREADS_DIR, id, 'messages.jsonl');
    const data = JSON.stringify({ thread: files.get(id).raw,
      messages: fs.existsSync(messages) ? fs.readFileSync(messages, 'utf8') : '' });
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const target = path.join(folder, id + '-' + hash(data) + '.json');
    if (!fs.existsSync(target)) {
      fs.writeFileSync(target + '.tmp', data, { mode: 0o600, flush: true });
      fs.renameSync(target + '.tmp', target);
    }
  }
}

export function legacyQueuePlans(q, { historical = false } = {}) {
  const batch = q.activeBatch;
  const builder = store.getThread(batch?.builder);
  const activeItems = batch && !batch.items?.length
    ? [{ id: 'legacy-batch-' + q.id + '-' + (batch.builder || 'unknown'), title: 'Unidentified active batch', brief: '' }]
    : batch?.items || [];
  const items = [...q.waitingItems || [], ...activeItems];
  return items.map((item, i) => {
    const id = item.id || hash(q.id + '/' + i + '/' + JSON.stringify(item));
    const index = i - (q.waitingItems?.length || 0);
    const active = index >= 0;
    const commits = builder?.batchCommits || [];
    const commit = item.commit || (active && commits.length === activeItems.length && new Set(commits).size === commits.length ? commits[index] : '');
    const legacy = { queue: q.id, batch: active ? q.id + '/' + (batch.builder || 'unknown') : null, item: id, index: active ? index : null, builder: active ? batch.builder : null,
      branch: active ? builder?.repoBranch || builder?.repoBranches?.[q.queueRepo] : null,
      base: active ? builder?.repoMain : null, commit: active ? commit : null,
      recordedHead: active ? builder?.batchHead : null, recordedCommits: active ? commits : [], recordedMerge: active ? builder?.repoMerged : null };
    const p = { id, title: item.title, repo: q.queueRepo, markdown: item.brief, source: item.source,
      approval: item.approval, dependencies: [], proposed: [], scopes: [], activity: [], legacy, created: historical ? q.createdAt : Date.now(),
      orderReason: (historical ? 'Saved in Hestia queue ' : 'Imported from Hestia queue ') + q.id };
    if (historical) {
      p.status = active ? 'reconcile' : 'preserved';
      p.step = active ? 'Saved batch' : 'Saved queue item';
      return p;
    }
    record(p, active ? 'reconcile' : 'preserved', active
      ? (builder ? 'Review the original branch and worktree before replacing this item.' : 'Original builder missing. Inspect the batch and approve a recovery plan.')
      : 'Waiting item preserved. Resume when ready.');
    return p;
  });
}

export function importLegacy() {
  if (!ownsBuilds()) return;
  const queues = store.listThreads().filter(q => q.kind === 'build-queue' && (q.waitingItems?.length || q.activeBatch));
  if (queues.length) snapshotLegacy();
  for (const q of queues) {
    const batch = q.activeBatch;
    const builder = store.getThread(batch?.builder);
    const rows = legacyQueuePlans(q);
    ledger.change(plans => {
      for (const row of rows) if (!plans.some(p => p.id === row.id)) plans.push(row);
      return true;
    });
    // The old pump also sees an empty queue if this data is reopened on an older binary.
    store.updateThread(q.id, { waitingItems: [], activeBatch: null,
      talosArchive: [...q.talosArchive || [], { waitingItems: q.waitingItems, activeBatch: batch }] });
    if (builder && store.mine(builder) && !repos.holds(q.queueRepo, builder.id)) {
      store.updateThread(builder.id, { talosRetired: true, state: 'ready', hidden: true, remerge: null,
        interrupted: 0, held: null, merging: null, deferred: true });
    }
  }
  // The queue itself or its builder pointer can have disappeared during an
  // earlier handover. Preserve a discoverable recovery record for that branch.
  const legacy = store.listThreads().filter(t => t.kind === 'batch-builder' && !t.talosRetired &&
    (t.repoBranch || !t.repoMerged) && t.repo);
  if (!legacy.length) return;
  const known = new Set(ledger.read().map(p => p.legacy?.builder));
  for (const b of legacy) {
    if (known.has(b.id)) continue;
    snapshotLegacy();
    ledger.change(plans => {
      const p = { id: 'legacy-builder-' + b.id, title: b.title, source: null, repo: b.repo, markdown: '',
        scopes: [], proposed: [], dependencies: [], activity: [], created: b.createdAt,
        legacy: { queue: b.batchQueue, builder: b.id, branch: b.repoBranch, base: b.repoMain,
          recordedHead: b.batchHead, recordedCommits: b.batchCommits || [] },
        orderReason: 'Original queue item mapping is unavailable.' };
      record(p, 'reconcile', 'Inspect the original builder and recover its branch before approving a replacement.');
      plans.push(p);
      return p;
    });
  }
}

// Verify ancestry against the advertised target SHA, never against a stale
// tracking ref. Fetching objects leaves branches and checked-out files alone.
export async function witness(repo, base, commit) {
  if (!base || !/^[0-9a-f]{40}$/.test(commit || '')) return null;
  const dir = repos.dirOf(repo);
  const target = 'refs/heads/' + base;
  const [head, ref] = (await git(dir, ['ls-remote', '--exit-code', 'origin', target])).trim().split(/\s+/);
  if (ref !== target) return null;
  await git(dir, ['cat-file', '-e', head]).catch(() => git(dir, ['fetch', '--no-tags', '--no-write-fetch-head', 'origin', head]));
  if (!await git(dir, ['merge-base', '--is-ancestor', commit, head]).then(() => true, () => false)) return null;
  return { base, head, commit, verified: Date.now() };
}

export async function inspectLegacy(plan) {
  const { legacy, repo } = plan;
  const dir = repos.dirOf(repo);
  const evidence = { checkout: dir, branch: legacy.branch, commit: legacy.commit };
  try {
    evidence.worktrees = (await git(dir, ['worktree', 'list', '--porcelain'])).trim();
    if (legacy.branch) {
      evidence.remoteBranch = (await git(dir, ['ls-remote', 'origin', 'refs/heads/' + legacy.branch])).trim();
      evidence.localHead = (await git(dir, ['rev-parse', '--verify', 'refs/heads/' + legacy.branch]).catch(() => '')).trim();
      const tree = evidence.worktrees.split('\n\n').find(entry => entry.split('\n').includes('branch refs/heads/' + legacy.branch));
      if (tree) evidence.changes = (await git(tree.split('\n')[0].slice(9), ['--no-optional-locks', 'status', '--porcelain'])).trim();
    }
    evidence.merge = await witness(repo, legacy.base, legacy.commit);
  } catch (err) { evidence.error = err.message; }
  if (!ownsBuilds()) return;
  ledger.change(plans => {
    const p = plans.find(x => x.id === plan.id);
    if (p?.status !== 'reconcile') return;
    p.evidence = evidence;
    if (evidence.merge) record(p, 'merged', 'Verified legacy item on target', evidence.merge.commit);
    return p;
  });
}
