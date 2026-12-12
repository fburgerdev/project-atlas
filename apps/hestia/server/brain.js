import { protectedTreePaths } from './gtd.js';
// The app's own clone of the brain vault.
//
// In the Claude app every session clones the vault from scratch. Here there is one clone
// that stays on disk, and the app, not Claude, keeps it current:
//
//   - before a turn starts, the clone is brought up to GitHub's state (at most once a
//     minute, a few hundred milliseconds when nothing changed);
//   - threads only read it. Several can run at once without stepping on each other;
//   - one job at a time writes it: the brain update, which commits and pushes.
//
// GitHub stays the ground truth. Nothing else may write this folder, so anything found
// changed outside a brain update is thrown away. (A thread that changes the vault's
// structure or rules does it in its own copy of the vault's repo, like any repo, and
// the app merges it on GitHub; this clone picks it up with its next refresh.)

import { isAway, report } from './repair.js';
import { enabled as chronosEnabled } from './chronos.js';
import fs from 'node:fs';
import path from 'node:path';
import { git, gitOk } from './git.js';
import { assertLease, withRepoLease } from './atlaslease.js';
import { identityFor, vaultRepo } from './repos.js';
import { log, vaultRulesFolder } from './config.js';
import { containsSecret, redact, refreshSecrets, secretNames } from './secrets.js';

let config;
let chain = Promise.resolve(); // serialises every git operation on the clone
let lastRefresh = 0;
let writer = null; // name of the job that currently owns the working tree

const status = { ready: false, head: '', error: '', refreshedAt: 0, unpushed: 0 };

export function initBrain(cfg) {
  config = cfg;
}

export function brainStatus() {
  return { ...status, writing: Boolean(writer) };
}

export const brainDir = () => config.brainDir;

// Where git runs. With the vault in its own repo (the default) that is the vault folder
// itself. With the vault on Mnemo (`vault.mode: "atlas"`, config.js) the vault is the folder
// `vaultPrefix` of a partial, sparse clone of the data repo, and git runs at the clone's root;
// every step below is then limited to that folder, never another app's, and nothing is pushed
// from here: a commit goes to Atlas, the data repo's one writer, which merges and pushes it.
const atlasMode = () => Boolean(config?.vaultAtlas);
function withVaultAuthority(holderId, work) {
  const full = vaultRepo(config.brainRepo);
  if (!holderId) return withRepoLease(full, null, 'exclusive', work);
  const check = () => assertLease(full, holderId);
  return check().then(() => work(check));
}
export const vaultRoot = () => config.vaultRoot || config.brainDir;
export const vaultPrefix = () => (config.vaultAtlas ? config.vaultPrefix : '');
export const vaultOnAtlas = () => atlasMode();
// Whether the vault has git history here (days.js, stats.js): its .git may be above it.
export const hasHistory = () => Boolean(config?.brainDir) && fs.existsSync(path.join(vaultRoot(), '.git'));
// Pathspec limiting a step to the vault's folder; nothing in the default mode, so every
// command there is exactly what it was.
const scope = () => (atlasMode() ? ['--', '.'] : []);
// A path git reports from the root, as a vault path.
const fromRoot = (p) => { const pre = vaultPrefix(); return pre && p.startsWith(`${pre}/`) ? p.slice(pre.length + 1) : p; };

// The vault's folders. `Core/` holds the dense, current facts that are read by default
// (it was called `Brain/` until 17-11-2026; a clone that still has the old folder keeps
// working). `Threads/` holds every thread as the app exports it, and `Archive/` the
// notes of finished projects: both are only searched, never read by default.
export const THREADS_FOLDER = 'Threads';
export const ARCHIVE_FOLDER = 'Archive';
export function coreName() {
  const dir = config?.brainDir;
  if (dir && !fs.existsSync(path.join(dir, 'Core')) && fs.existsSync(path.join(dir, 'Brain'))) return 'Brain';
  return 'Core';
}
export const corePath = (rel = '') => (rel ? `${coreName()}/${rel}` : coreName());

function serial(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

async function head() {
  return (await git(vaultRoot(), ['rev-parse', '--short', 'HEAD'])).trim();
}

// Throws away what is uncommitted in the vault. `run` is git (throws) or gitOk (never does).
async function discardTree(run) {
  if (!atlasMode()) {
    await run(config.brainDir, ['reset', '--hard', 'HEAD']);
    await run(config.brainDir, ['clean', '-fd']);
    return;
  }
  // Only the vault's folder: index and files back to HEAD, new files gone. Another app's
  // folder (never checked out here anyway) is not touched.
  await run(config.brainDir, ['restore', '--source=HEAD', '--staged', '--worktree', '--', '.']);
  await run(config.brainDir, ['clean', '-fd', '--', '.']);
}

const strayChanges = async () => (await git(config.brainDir, ['status', '--porcelain', ...scope()])).trim();

// Paths Claude must never read (the Scratchpad) or has no use for are left out of the
// clone's working folder altogether, with git's sparse checkout. They stay in the
// repository and on GitHub untouched; they are just never written to this disk, so no
// run can read or change them.
async function applyHiddenPaths() {
  const hidden = config.hiddenPaths || [];
  if (atlasMode()) {
    // Only the vault's folder of the data repo is ever checked out, minus the hidden paths.
    const pre = vaultPrefix();
    const patterns = [`/${pre}/`, ...hidden.map((p) => `!/${pre}/${p.replace(/^\/+|\/+$/g, '')}`)];
    await git(vaultRoot(), ['sparse-checkout', 'set', '--no-cone', '--', ...patterns]);
    return;
  }
  if (!hidden.length) {
    await gitOk(config.brainDir, ['sparse-checkout', 'disable']);
    return;
  }
  const patterns = ['/*', ...hidden.map((p) => `!/${p.replace(/^\/+|\/+$/g, '')}`)];
  await git(config.brainDir, ['sparse-checkout', 'set', '--no-cone', '--', ...patterns]);
}

export function ensureClone() {
  return serial(async () => {
    try {
      const root = vaultRoot();
      if (!fs.existsSync(path.join(root, '.git'))) {
        fs.mkdirSync(path.dirname(root), { recursive: true });
        const remote = atlasMode() ? config.vaultRemote : config.brainRepo;
        log(`cloning ${remote}${atlasMode() ? ` (only ${vaultPrefix()})` : ''}`);
        await git(path.dirname(root), [
          'clone', '--no-checkout', ...(atlasMode() ? ['--filter=blob:none'] : []), '--branch', config.brainBranch, remote, root,
        ], { timeout: 600_000 });
        await applyHiddenPaths();
        await git(root, ['checkout', '--quiet', config.brainBranch]);
      } else {
        await applyHiddenPaths();
      }
      status.head = await head();
      status.ready = true;
      status.error = '';
    } catch (err) {
      status.ready = false;
      status.error = `The brain could not be cloned: ${err.message}`;
      log(status.error);
    }
    return brainStatus();
  });
}

// Brings the clone up to GitHub's state. Skipped while a brain update owns the tree.
// Never throws: offline, the threads simply work on the last state the laptop saw.
let netFails = 0;
let netSince = 0;
let retryTimer = null;
let onRetried = null; // tells the page when a quiet retry got through
export const onBrainRetried = (fn) => { onRetried = fn; };

export function refresh({ force = false } = {}) {
  return serial(async () => {
    if (!status.ready || writer) return brainStatus();
    if (!force && Date.now() - lastRefresh < 60_000) return brainStatus();
    lastRefresh = Date.now();
    const dir = vaultRoot();
    const branch = config.brainBranch;
    try {
      // Threads must not write here. Whatever did: discard it.
      const dirty = await strayChanges();
      if (dirty) {
        log(`brain clone had stray changes, discarding:\n${dirty}`);
        await discardTree(git);
      }
      await git(dir, ['fetch', '--quiet', 'origin', branch]);
      const [ahead, behind] = (await git(dir, ['rev-list', '--left-right', '--count', `HEAD...origin/${branch}`]))
        .trim().split(/\s+/).map(Number);
      if (behind > 0 && ahead === 0) {
        await git(dir, ['merge', '--ff-only', '--quiet', `origin/${branch}`]);
      } else if (ahead > 0) {
        // A brain update committed but could not push (offline, or Atlas was not there). Try again now.
        if (behind > 0) await rebaseOnto(dir, branch);
        const subject = (await git(dir, ['log', '-1', '--format=%s'])).trim();
        await withVaultAuthority(null, () => publish(subject));
      }
      status.unpushed = 0;
      status.head = await head();
      status.refreshedAt = Date.now();
      status.error = '';
      netSince = 0;
      netFails = 0;
    } catch (err) {
      if (isAway(err)) {
        try { status.unpushed = Number((await git(dir, ['rev-list', '--count', `origin/${branch}..HEAD`])).trim()); } catch { /* leave as is */ }
        // The network is away (the laptop just woke), or the fetch was stopped by its
        // timeout because the laptop slept in the middle of it: try again by itself, with
        // growing pauses, and say nothing unless it lasts.
        netFails += 1;
        netSince ||= Date.now();
        const wait = Math.min(120_000, 10_000 * 2 ** Math.min(netFails - 1, 4));
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => refresh({ force: true }).then(() => onRetried?.()), wait);
        retryTimer.unref?.();
        if (netFails === 1) log(`brain: GitHub is not reachable; trying again by itself (${err.message.slice(-80)})`);
        if (Date.now() - netSince > 10 * 60_000) status.error = err.atlasAway
          ? 'Atlas has not taken the brain update\'s commit for more than ten minutes, so it waits here. The app keeps trying.'
          : 'GitHub has not been reachable for more than ten minutes. The app keeps trying; the brain here may be behind.';
        return brainStatus();
      }
      status.error = `The brain could not be brought up to date: ${err.message}`;
      log(status.error);
      report('bringing the brain up to date', err.message);
      try {
        status.unpushed = Number((await git(dir, ['rev-list', '--count', `origin/${branch}..HEAD`])).trim());
      } catch { /* leave as is */ }
    }
    return brainStatus();
  });
}

async function rebaseOnto(dir, branch) {
  try {
    await git(dir, [...(await identityFor(dir)), 'rebase', '--quiet', `origin/${branch}`]);
  } catch (err) {
    await gitOk(dir, ['rebase', '--abort']);
    throw new Error(`the app's commit conflicts with a newer one on GitHub (${err.message})`);
  }
}

// Gives one job the working tree. While it runs, refresh() leaves the clone alone.
export async function withWriter(name, fn) {
  if (writer) throw new Error(`"${writer}" is already writing the brain`);
  writer = name;
  try {
    return await fn();
  } finally {
    writer = null;
    lastRefresh = 0;
  }
}

// Takes the working tree for `name`, waiting while someone else writes. The brain update
// and the turns of its own thread (which file Florian's answers, 23-11-2026) use this,
// so either waits for the other. Returns the function that gives the tree back.
export async function takeWriter(name, { onWait } = {}) {
  let told = false;
  while (writer) {
    if (!told) { told = true; onWait?.(writer); }
    await new Promise((r) => setTimeout(r, 300));
  }
  writer = name;
  return () => {
    if (writer !== name) return;
    writer = null;
    lastRefresh = 0;
  };
}

// Called by the brain update, inside withWriter: start from GitHub's current state.
export function pullForWriting({ publishPending = false, holderId } = {}) {
  return serial(() => withVaultAuthority(holderId, async (check) => {
    const dir = vaultRoot();
    const branch = config.brainBranch;
    const dirty = await strayChanges();
    if (dirty) {
      log(`brain clone had stray changes before a brain update, discarding:\n${dirty}`);
      await discardTree(git);
    }
    // A laptop waking up can briefly have no DNS. Retry the fetch only,
    // before filing starts, so we never replay model or calendar writes.
    for (const delay of [1000, 3000, 0]) {
      try { await git(dir, ['fetch', '--quiet', 'origin', branch]); break; }
      catch (error) {
        if (!delay || !isAway(error) || error.timedOut) throw error;
        await new Promise(resolve => setTimeout(resolve,delay));
        await check();
      }
    }
    const [ahead, behind] = (await git(dir, ['rev-list', '--left-right', '--count', `HEAD...origin/${branch}`]))
      .trim().split(/\s+/).map(Number);
    if (behind > 0 && ahead === 0) await git(dir, ['merge', '--ff-only', '--quiet', `origin/${branch}`]);
    else if (behind > 0) await rebaseOnto(dir, branch);
    if (ahead && publishPending) {
      const subject = (await git(dir, ['log', '-1', '--format=%s'])).trim();
      await check();
      await publish(subject);
      status.unpushed = 0;
    }
    status.head = await head();
  }));
}

// Commits whatever the brain update changed and pushes it. Returns null when nothing
// changed. Protected paths are put back first, whatever the run did to them.
export function commitAndPush({ subject, body, verifyChanges, holderId }) {
  return serial(() => withVaultAuthority(holderId, async (check) => {
    const dir = config.brainDir;
    const branch = config.brainBranch;
    const restored = [];
    const protectedPaths = chronosEnabled() && writer !== 'Chronos'
      ? [...config.protectedPaths, corePath('Calendar.md')] : config.protectedPaths;
    const treePaths = protectedTreePaths.map(p => corePath(p));
    for (const p of [...protectedPaths, ...treePaths]) {
      const spec = `:(literal)${p}`;
      const touched = (await git(dir, ['status', '--porcelain', '--', spec])).trim();
      if (!touched) continue;
      restored.push(p);
      await git(dir, ['reset', '--quiet', 'HEAD', '--', spec]);
      await gitOk(dir, ['checkout', 'HEAD', '--', spec]);
      await git(dir, ['clean', '-fdq', '--', spec]);
      if ((await git(dir, ['status', '--porcelain', '--', spec])).trim()) throw Error('Could not restore protected path: ' + p);
    }
    if (restored.length) log(`brain update touched protected paths, put back: ${restored.join(', ')}`);

    await git(dir, ['add', '-A', ...scope()]);
    if (await gitOk(dir, ['diff', '--cached', '--quiet'])) {
      verifyChanges?.([], restored);
      return null;
    }

    // The last check: a secret value still in a staged text file is replaced by its
    // placeholder before it is committed, and the report names the file.
    const redacted = await redactStaged(dir);
    if (redacted.length) {
      log(`brain update: a secret value was in ${redacted.join(', ')}; replaced by its placeholder before committing`);
      await git(dir, ['add', '-A', ...scope()]);
    }

    const files = (await git(dir, ['diff', '--cached', '--name-status', '--no-renames', '--relative', '-z']))
      .split('\0').filter(Boolean);
    const changes = [];
    for (let i = 0; i + 1 < files.length; i += 2) changes.push({ change: files[i], path: files[i + 1] });
    verifyChanges?.(changes, restored);

    const identity = await identityFor(dir);
    await check();
    await git(dir, [...identity, 'commit', '--quiet', '-m', subject, '-m', body]);
    const commit = await head();
    status.head = commit;

    let pushed = false;
    let pushError = '';
    const root = vaultRoot();
    for (let attempt = 0; attempt < 2 && !pushed; attempt += 1) {
      await check();
      try {
        await publish(subject);
        pushed = true;
      } catch (err) {
        pushError = err.message;
        if (err.atlasAway) break; // kept here; refresh() hands it over once Atlas takes it
        try {
          await git(root, ['fetch', '--quiet', 'origin', branch]);
          await rebaseOnto(root, branch);
        } catch (inner) {
          pushError = inner.message;
          break;
        }
      }
    }
    status.unpushed = pushed ? 0 : 1;
    status.head = await head();
    return { commit: status.head, pushed, pushError, changes, restored, redacted };
  }));
}

// The commit at HEAD into the vault's main on GitHub: pushed (the vault's own repo), or handed
// to Atlas (the vault on Mnemo), which merges it into the data repo's main and pushes it. Either
// way local main ends up at GitHub's main, with the commit in it.
async function publish(message) {
  const root = vaultRoot();
  const branch = config.brainBranch;
  if (!atlasMode()) {
    await git(root, ['push', '--quiet', 'origin', `HEAD:${branch}`]);
    return;
  }
  await handToAtlas(branch, message);
  await git(root, ['merge', '--ff-only', '--quiet', `origin/${branch}`]);
}

// Asks Atlas to merge `ref` of this clone into the data repo's main (POST /api/data/merge,
// apps/atlas/server.mjs), then checks that GitHub has it. When Atlas does not answer, or has
// not got it onto GitHub, the error is `atlasAway`: the commit stays here, counted as
// unpushed, and goes over on a later try, the way a push that failed offline does.
async function handToAtlas(ref, message) {
  const root = vaultRoot();
  const branch = config.brainBranch;
  let res;
  try {
    res = await fetch(`${config.atlasUrl}/api/data/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: root, ref, message: String(message || '').slice(0, 200) }),
      signal: AbortSignal.timeout(10 * 60_000),
    });
  } catch (err) {
    const away = new Error(`Atlas is not reachable at ${config.atlasUrl} (${err.cause?.code || err.message}); the commit waits here`);
    away.atlasAway = true;
    throw away;
  }
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) {
    const failed = new Error(`Atlas did not merge the vault's commit: ${answer.error || `it answered ${res.status}`}`);
    // Atlas up but without its data home (starting, or another machine): wait as when it is down.
    if (res.status === 400 && /no data home/i.test(String(answer.error))) failed.atlasAway = true;
    throw failed;
  }
  await git(root, ['fetch', '--quiet', 'origin', branch]);
  if (!(await gitOk(root, ['merge-base', '--is-ancestor', ref, `origin/${branch}`]))) {
    const late = new Error('Atlas merged the vault\'s commit, but GitHub does not have it yet (Atlas sends it with its next push); the commit waits here');
    late.atlasAway = true;
    throw late;
  }
}

// For repos.js: a vault thread's branch in this clone, merged through Atlas the same way.
export function publishBranch(ref, message, holderId) {
  return serial(() => withVaultAuthority(holderId, () => handToAtlas(ref, message)));
}

// For repos.js: a git step on the vault's clone, in line with the ones here.
export const vaultGit = (fn) => serial(fn);

// Whether a commit could leave now (the night prune asks before it starts): a dry run of the
// push, or an Atlas that answers as the data home.
export async function checkPublish() {
  if (!atlasMode()) return git(vaultRoot(), ['push', '--dry-run', '--quiet', 'origin', `HEAD:${config.brainBranch}`]);
  let st;
  try { st = await (await fetch(`${config.atlasUrl}/api/data`, { signal: AbortSignal.timeout(15_000) })).json(); } catch (err) { throw new Error(`Atlas is not reachable at ${config.atlasUrl} (${err.cause?.code || err.message})`); }
  if (!st?.home?.ready) throw new Error(`Atlas at ${config.atlasUrl} is not the data home here`);
  return '';
}

// Staged text files (added or changed) that held a secret value, redacted in place.
const TEXT_PATH = /\.(md|txt|csv|json|jsonl|html?|ya?ml)$/i;
export async function redactStaged(dir) {
  await refreshSecrets();
  if (!secretNames().length) return [];
  const staged = (await git(dir, ['diff', '--cached', '--name-only', '--diff-filter=AM', '--no-renames', '--relative', '-z'])).split('\0').filter(Boolean);
  const out = [];
  for (const rel of staged) {
    if (!TEXT_PATH.test(rel)) continue;
    const file = path.join(dir, ...rel.split('/'));
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (!containsSecret(text)) continue;
    fs.writeFileSync(file, redact(text));
    out.push(rel);
  }
  return out;
}

// ---------- reading the vault for the interface ----------

function insideVault(rel) {
  const full = path.resolve(config.brainDir, rel);
  const root = path.resolve(config.brainDir) + path.sep;
  if (!full.startsWith(root)) return null;
  if (full.split(path.sep).includes('.git')) return null;
  return full;
}

export function readVaultFile(rel) {
  const full = insideVault(rel);
  if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
  return { path: path.relative(config.brainDir, full).split(path.sep).join('/'), full };
}

// A thread's file by the thread's id ([[Threads/<id>|title]]): the id stays when the thread
// is renamed and its file with it. Looked up anew each time, since a link is clicked rarely.
function threadById(id) {
  const dir = path.join(config.brainDir, THREADS_FOLDER);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  for (const name of names) {
    if (!name.endsWith('.md')) continue;
    let text = '';
    try { text = fs.readFileSync(path.join(dir, name), 'utf8').slice(0, 2000); } catch { continue; }
    if (/^Thread:\s*(\S+)\s*$/m.exec(text)?.[1] === id) return { path: `${THREADS_FOLDER}/${name}`, full: path.join(dir, name) };
  }
  return null;
}

let noteIndex = { head: null, byName: new Map(), at: 0 };

function indexNotes() {
  const byName = new Map();
  const visit = (dir, top = false) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === '.obsidian') continue;
      // Already visited first, or never a link's target: a thread's title must not
      // stand in for a note of the same name.
      if (top && (entry.name === coreName() || entry.name === THREADS_FOLDER)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else {
        const key = entry.name.replace(/\.md$/i, '').toLowerCase();
        if (!byName.has(key)) byName.set(key, full);
      }
    }
  };
  // The current notes win over everything else of the same name (an archived project
  // whose name is in use again, a file kept for reference).
  visit(path.join(config.brainDir, coreName()));
  visit(config.brainDir, true);
  noteIndex = { head: status.head, byName, at: Date.now() };
}

// Resolves an Obsidian link target ("Next Actions" or a path)
// to a file in the vault, the way Obsidian does: by file name, wherever it sits.
export function resolveWikilink(target) {
  if (!status.ready) return null;
  const clean = target.split('#')[0].split('|')[0].trim();
  if (!clean) return null;
  for (const candidate of [clean, `${clean}.md`]) {
    const direct = readVaultFile(candidate);
    if (direct) return direct;
  }
  if (clean.startsWith(`${THREADS_FOLDER}/`)) {
    const id = clean.slice(THREADS_FOLDER.length + 1);
    if (/^[a-z0-9]+$/.test(id)) return threadById(id);
  }
  const base = clean.split('/').pop().replace(/\.md$/i, '').toLowerCase();
  if (noteIndex.head !== status.head) indexNotes();
  let full = noteIndex.byName.get(base);
  // The index is kept per commit, but files also move without one (a brain update that
  // is still writing renames a note): an entry whose file is gone means the index is old.
  // The other half: the note's new name is not in the index yet. Only a brain update
  // moves files without a commit, so only while one is writing is a miss looked at
  // again, and not more often than every two seconds.
  if ((full && !fs.existsSync(full)) || (!full && writer && Date.now() - noteIndex.at > 2000)) {
    indexNotes();
    full = noteIndex.byName.get(base);
  }
  if (!full) return null;
  return { path: path.relative(config.brainDir, full).split(path.sep).join('/'), full };
}

// The vault files that go into every thread's instructions.
export function readPreload() {
  const out = [];
  for (const rel of config.preload || []) {
    const current = rel.replace(/^(?:Claude|Agent)\//, () => vaultRulesFolder(config.brainDir) + '/');
    const file = readVaultFile(current);
    if (!file) continue;
    out.push({ path: file.path, text: fs.readFileSync(file.full, 'utf8') });
  }
  return out;
}

// The files a running brain update has changed or added so far, as vault paths.
export function changedPaths() {
  return serial(async () => {
    const out = await git(config.brainDir, ['status', '--porcelain', '-z', '--untracked-files=all', ...scope()]);
    const paths = [];
    const parts = out.split('\0');
    for (let i = 0; i < parts.length; i += 1) {
      if (!parts[i]) continue;
      paths.push(fromRoot(parts[i].slice(3)));
      if (/^[RC]/.test(parts[i])) i += 1; // the old name of a renamed file follows
    }
    return paths;
  });
}

// Throws away whatever is uncommitted in the clone (a brain update that failed midway).
export function discardChanges(holderId) {
  return serial(() => withVaultAuthority(holderId, () => discardTree(gitOk)));
}
