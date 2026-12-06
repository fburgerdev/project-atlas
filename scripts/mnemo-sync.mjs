// Brings the Mnemo mirror in data-project-atlas (apps/mnemo) up to date with fburgerdev/brain.
//
//   node scripts/mnemo-sync.mjs                 through the running Atlas (the data home), which merges and pushes
//   node scripts/mnemo-sync.mjs --into <clone>  merges into a local clone of data-project-atlas instead (no push)
//
// It never writes to brain: a fresh clone (--no-local) is rewritten with git-filter-repo so every file
// sits under apps/mnemo/ (filter-repo also drops the clone's link back to GitHub). The rewrite is
// deterministic, so the commits already imported come out with the same ids and only the new ones are
// merged. Run by hand, or by the thread that moves Hestia onto apps/mnemo: nothing runs on a timer.
// Needs git and Python; git-filter-repo is installed into Atlas's data folder the first time.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SOURCE = 'https://github.com/fburgerdev/brain.git';
const PREFIX = 'apps/mnemo';
const ATLAS = process.env.ATLAS_URL || 'http://127.0.0.1:4700';
const intoArg = process.argv.indexOf('--into');
const into = intoArg > 0 ? path.resolve(process.argv[intoArg + 1] || '') : null;

const say = (...a) => console.log('[mnemo]', ...a);
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.longpaths=true', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const localData = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
const pylib = path.join(localData, 'atlas', 'tools', 'pylib');
const python = process.platform === 'win32' ? 'python' : 'python3';
const env = { ...process.env, PYTHONPATH: pylib + path.delimiter + (process.env.PYTHONPATH || '') };
if (spawnSync(python, ['-c', 'import git_filter_repo'], { env }).status !== 0) {
  say('installing git-filter-repo into', pylib);
  const r = spawnSync(python, ['-m', 'pip', 'install', '-q', '--target', pylib, 'git-filter-repo'], { stdio: 'inherit' });
  if (r.status !== 0) { console.error('could not install git-filter-repo'); process.exit(1); }
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mnemo-sync-'));
const copy = path.join(work, 'brain-copy');
try {
  say('cloning brain (read only)');
  execFileSync('git', ['-c', 'core.longpaths=true', 'clone', '-q', '--no-local', SOURCE, copy], { stdio: 'inherit' });
  const head = git(copy, 'rev-parse', 'HEAD');
  const count = git(copy, 'rev-list', '--count', 'HEAD');
  const r = spawnSync(python, ['-m', 'git_filter_repo', '--to-subdirectory-filter', PREFIX, '--force', '--quiet'], { cwd: copy, env, stdio: 'inherit' });
  if (r.status !== 0) throw new Error('git-filter-repo failed');
  const message = `mnemo: brain up to ${head.slice(0, 7)} (${count} commits)`;

  if (into) {
    git(into, 'fetch', '-q', '--no-tags', copy, 'main');
    const before = git(into, 'rev-parse', 'HEAD');
    git(into, '-c', 'user.name=Atlas', '-c', 'user.email=atlas@localhost', 'merge', '--no-edit', '-q', '--allow-unrelated-histories', '-m', message, 'FETCH_HEAD');
    const after = git(into, 'rev-parse', 'HEAD');
    say(after === before ? 'already up to date' : `merged into ${into} (not pushed): ${message}`);
  } else {
    const st = await fetch(`${ATLAS}/api/data`).then((x) => x.json()).catch(() => null);
    if (!st?.home?.ready) throw new Error(`Atlas at ${ATLAS} is not the data home here; use --into <clone of data-project-atlas>`);
    const res = await fetch(`${ATLAS}/api/data/merge`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: copy, ref: 'main', message }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || `Atlas answered ${res.status}`);
    say(j.same ? 'already up to date' : `merged and pushed by Atlas: ${message}`);
  }
} catch (e) {
  console.error('[mnemo]', e.message);
  process.exitCode = 1;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
