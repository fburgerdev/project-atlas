// Atlas's own state, kept in a git repo (fburgerdev/data-atlas by default): registry.json there is the truth,
// so any Atlas, on any device, starts from the same state, and a lost machine loses nothing.
// Atlas keeps a clone in its data folder, pulls at start and every few minutes, and commits and pushes each change.
// Without the repo (no network at the first start, or ATLAS_DATA_REPO=""), it works on a local file and says so.

import { execFile } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';

function git(cwd, args, timeout = 60000) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout, windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: (stdout || '').trim(), err: (stderr || '').trim() || String(err?.message || '') }));
  });
}
function cmd(bin, args, timeout = 120000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, err: (stderr || '').trim() || String(err?.message || '') }));
  });
}

// "owner/name" clones through gh (uses its login); anything else (a URL or a path) through git.
const isGhName = (repo) => /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo) && !existsSync(repo);

export function createStore({ dataDir, repo, seedFile, log = () => {} }) {
  const localFile = path.join(dataDir, 'registry.json');
  const dir = path.join(dataDir, 'data-atlas');
  const file = path.join(dir, 'registry.json');
  const status = { mode: repo ? 'git' : 'local', repo: repo || null, synced: null, error: null };
  let queue = Promise.resolve();
  const serial = (fn) => (queue = queue.then(fn, fn));

  async function identity() {
    // Commits carry the person's own git identity where there is one, else "Atlas".
    const name = await git(dir, ['config', 'user.name']);
    const email = await git(dir, ['config', 'user.email']);
    return name.out && email.out ? [] : ['-c', 'user.name=Atlas', '-c', 'user.email=atlas@localhost'];
  }

  async function push() {
    let r = await git(dir, ['push', '-q', 'origin', 'HEAD:main']);
    if (!r.ok) {
      await git(dir, ['pull', '-q', '--rebase', 'origin', 'main']);
      r = await git(dir, ['push', '-q', 'origin', 'HEAD:main']);
    }
    if (r.ok) { status.synced = new Date().toISOString(); status.error = null; }
    else { status.error = 'could not push: ' + r.err.split('\n')[0]; log('data-atlas:', status.error); }
    return r.ok;
  }

  async function commit(message, paths = ['registry.json']) {
    await git(dir, ['add', '-A', '--', ...paths]);
    const staged = await git(dir, ['diff', '--cached', '--quiet']);
    if (staged.ok) return push(); // nothing new; still try to push what is waiting
    const r = await git(dir, [...(await identity()), 'commit', '-q', '-m', message]);
    if (!r.ok) { status.error = 'could not commit: ' + r.err.split('\n')[0]; return false; }
    return push();
  }

  async function pull() {
    if (status.mode !== 'git') return;
    const r = await git(dir, ['pull', '-q', '--rebase', '--autostash', 'origin', 'main']);
    if (r.ok) { status.synced = new Date().toISOString(); if (!/push/.test(status.error || '')) status.error = null; }
    else status.error = 'could not pull: ' + r.err.split('\n')[0];
  }

  async function init() {
    if (!repo) { await ensureLocal(); return; }
    if (!existsSync(path.join(dir, '.git'))) {
      const r = isGhName(repo) ? await cmd('gh', ['repo', 'clone', repo, dir]) : await cmd('git', ['clone', '-q', repo, dir]);
      if (!r.ok) {
        status.mode = 'local'; status.error = `could not clone ${repo}: ${r.err.split('\n')[0]}`;
        log('data-atlas:', status.error, '- working on the local file');
        await ensureLocal();
        return;
      }
      log('data-atlas cloned into', dir);
    }
    await pull();
    if (!existsSync(file)) {
      // First start with this repo: take over what this Atlas recorded so far, else the seed.
      const from = existsSync(localFile) ? localFile : seedFile;
      await fs.copyFile(from, file);
      await serial(() => commit(`atlas: first registry, from ${from === seedFile ? 'the seed' : 'this device'}`));
      log('data-atlas: registry.json added from', from);
    }
  }

  async function ensureLocal() {
    if (!existsSync(localFile)) await fs.copyFile(seedFile, localFile);
  }

  const current = () => (status.mode === 'git' ? file : localFile);
  // Other files in the repo (encrypted credentials under secrets/); in local mode under the data folder.
  const base = () => (status.mode === 'git' ? dir : path.join(dataDir, 'local'));
  const safeRel = (rel) => { if (!/^[a-z0-9-]+\/[a-z0-9._-]+$/i.test(rel)) throw new Error('bad path'); return rel; };

  return {
    status,
    dir,
    init,
    pull: () => serial(pull),
    async read() { return JSON.parse(await fs.readFile(current(), 'utf8')); },
    async readText(rel) {
      try { return await fs.readFile(path.join(base(), safeRel(rel)), 'utf8'); } catch { return null; }
    },
    writeText(rel, text, message) {
      return serial(async () => {
        if (status.mode === 'git') await pull();
        const f = path.join(base(), safeRel(rel));
        await fs.mkdir(path.dirname(f), { recursive: true });
        await fs.writeFile(f, text);
        if (status.mode === 'git') await commit(message, [rel]);
      });
    },
    remove(rel, message) {
      return serial(async () => {
        if (status.mode === 'git') await pull();
        await fs.rm(path.join(base(), safeRel(rel)), { force: true });
        if (status.mode === 'git') await commit(message, [rel]);
      });
    },
    write(reg, message = 'atlas: registry changed') {
      return serial(async () => {
        if (status.mode === 'git') await pull();
        const target = current();
        try { await fs.copyFile(target, path.join(dataDir, 'registry.prev.json')); } catch {}
        const tmp = target + '.tmp';
        await fs.writeFile(tmp, JSON.stringify(reg, null, 2) + '\n');
        await fs.rename(tmp, target);
        if (status.mode === 'git') await commit(message);
      });
    },
  };
}
