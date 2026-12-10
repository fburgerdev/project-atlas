// Runs Project Atlas apps on this machine straight from the project-atlas clone, and deploys:
//   start     each app named in config `run`, from <repo>/apps/<app>, as a child of Atlas, with its
//             data folder from the data home (the env variable its atlas.json `local.dataEnv` names),
//             PORT, HOST=127.0.0.1 and the `local.env` lines ({port}, {data}, {brain}, {repo} filled in)
//   restart   a crashed app again after 5 s, then longer, up to 5 minutes between tries
//   timers    `local.timers` in atlas.json: { at: "06:00", post: "/api/daily" } once a day, caught up
//             at the first chance if the machine was off; { everyMin: 60, post: "/api/plays" }
//   deploy    every 5 minutes: fetch main, fast-forward the clone, restart only the apps whose folder
//             in the clone differs from what they started on (npm ci first if their package files
//             changed), whoever moved the clone. Atlas on older code than apps/atlas restarts itself
//             (exit code 75; run.cmd starts it again). Hestia is not run here: it notices the
//             new code itself and restarts when it is idle.
// Pure parts (env, timers, which apps a change touches) are exported for the tests.

import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { portFor } from './workspace.mjs';

export const RESTART_CODE = 75;

export function fill(text, vars) {
  return String(text).replace(/\{(port|data|brain|repo)\}/g, (_, k) => vars[k] ?? '');
}

// Where the brain is on this machine, for `{brain}` and the secret import. The setting is
// ATLAS_BRAIN, else config `brain`: a folder, or the word "mnemo" for the brain's copy in the data
// home (<data home>/apps/mnemo, docs/data.md "Mnemo: the brain"). Without either, Hestia's old
// clone of fburgerdev/brain (`fallback`), as before. `set` says whether a setting was given.
export function resolveBrain({ env, config, homeDir, fallback }) {
  const v = String(env || config || '').trim();
  if (!v) return { dir: fallback, set: false, mnemo: false };
  if (v.toLowerCase() === 'mnemo') return { dir: homeDir ? path.join(homeDir, 'apps', 'mnemo') : '', set: true, mnemo: true };
  return { dir: v, set: true, mnemo: false };
}

// The environment an app starts with.
export function envFor(manifest, { port, data, brain, repo }) {
  const local = manifest.local || {};
  const vars = { port: String(port), data, brain, repo };
  const env = { PORT: String(port), HOST: '127.0.0.1', ATLAS_APP_DATA: data };
  if (local.dataEnv) env[local.dataEnv] = data;
  for (const [k, v] of Object.entries({ ...(manifest.env || {}), ...(local.env || {}) })) env[k] = fill(v, vars);
  return env;
}

// Apps (of those given) whose folder a list of changed paths touches.
export function touched(paths, apps) {
  return apps.filter((a) => paths.some((p) => p.startsWith(`apps/${a}/`)));
}

const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Which timers are due now. `last` maps a timer id to its last run (ISO for everyMin, a day key for at).
export function dueTimers(timers, last, now) {
  const due = [];
  for (const t of timers) {
    if (t.at) {
      const [h, m] = t.at.split(':').map(Number);
      const mins = now.getHours() * 60 + now.getMinutes();
      if (mins >= h * 60 + m && last[t.id] !== key(now)) due.push(t);
    } else if (t.everyMin) {
      const prev = last[t.id] ? new Date(last[t.id]).getTime() : 0;
      if (now.getTime() - prev >= t.everyMin * 60_000) due.push(t);
    }
  }
  return due;
}

function git(cwd, args, timeout = 120000) {
  return new Promise((resolve) => execFile('git', args, { cwd, timeout, windowsHide: true, maxBuffer: 16 << 20 }, (err, out, e) =>
    resolve({ ok: !err, out: (out || '').trim(), err: (e || '').trim() || String(err?.message || '') })));
}

// The command line of a running process, or '' (gone, or not readable).
function commandLine(pid) {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`], { windowsHide: true, timeout: 15000 }, (err, out) => resolve(err ? '' : String(out).trim()));
    } else {
      fs.readFile(`/proc/${Number(pid)}/cmdline`, (err, buf) => resolve(err ? '' : buf.toString().replace(/\0/g, ' ')));
    }
  });
}

export function createRunner({ repo, names, dataFor, brain, logDir, stateFile, pidFile = stateFile + '.pids', workspace, childEnv = {}, log = () => {}, onSelfChanged = () => {} }) {
  const apps = new Map(); // name -> { name, manifest, port, child, state, since, restarts, error, timers }
  const status = { repo, deploy: { at: null, head: null, error: null, last: null } };
  let last = {};
  try { last = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
  const saveLast = () => { try { fs.writeFileSync(stateFile, JSON.stringify(last, null, 2)); } catch {} };
  let stopping = false;

  const savePids = () => {
    const pids = Object.fromEntries([...apps.values()].filter((a) => a.child).map((a) => [a.name, a.child.pid]));
    try { fs.writeFileSync(pidFile, JSON.stringify(pids)); } catch {}
  };

  // An app left running by an Atlas that was killed (Windows does not end a child with its parent)
  // would hold the port. Only the PIDs Atlas itself saved are looked at, and one is ended only if
  // its command line still is node running from that app's folder in the repo.
  async function clearLeftovers() {
    let pids = {};
    try { pids = JSON.parse(fs.readFileSync(pidFile, 'utf8')); } catch { return; }
    for (const [name, pid] of Object.entries(pids)) {
      if (!names.includes(name)) continue;
      const line = (await commandLine(pid)).toLowerCase();
      if (!line || !line.includes('node')) continue;
      if (!(await portHeldBy(apps.get(name), pid))) continue;
      try { process.kill(Number(pid)); log(`run: ended ${name} left over from the last Atlas (pid ${pid})`); } catch {}
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  // Whether the app's port is held by that PID (Windows: Get-NetTCPConnection; elsewhere: assume so).
  function portHeldBy(a, pid) {
    let port;
    try { port = manifestOf(a.name).port; } catch { return Promise.resolve(false); }
    if (process.platform !== 'win32') return Promise.resolve(true);
    return new Promise((resolve) => execFile('powershell', ['-NoProfile', '-Command', `(Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`],
      { windowsHide: true, timeout: 15000 }, (err, out) => resolve(!err && String(out).trim() === String(pid))));
  }

  function manifestOf(name) {
    const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'apps', name, 'atlas.json'), 'utf8'));
    manifest.port = portFor(manifest, name, workspace);
    return manifest;
  }

  function npm(cwd, args) {
    return new Promise((resolve) => {
      const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd, shell: process.platform === 'win32', windowsHide: true, stdio: 'ignore' });
      child.on('error', () => resolve(false));
      child.on('exit', (code) => resolve(code === 0));
    });
  }

  async function install(name, force = false) {
    const cwd = path.join(repo, 'apps', name);
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    if (!Object.keys(pkg.dependencies || {}).length) return true;
    if (!force && fs.existsSync(path.join(cwd, 'node_modules'))) return true;
    log(`run: ${name}: npm ci`);
    return npm(cwd, fs.existsSync(path.join(cwd, 'package-lock.json')) ? ['ci', '--omit=dev', '--no-audit', '--no-fund'] : ['install', '--omit=dev', '--no-audit', '--no-fund']);
  }

  function start(name) {
    const a = apps.get(name);
    if (!a || a.child || stopping) return;
    let manifest;
    try { manifest = a.manifest = manifestOf(name); } catch (e) { a.state = 'broken'; a.error = 'atlas.json: ' + e.message; return; }
    const local = manifest.local || {};
    if (!local.start) { a.state = 'broken'; a.error = 'atlas.json has no local.start'; return; }
    a.port = manifest.port;
    const data = dataFor(name);
    const env = { ...process.env, ...childEnv, ...envFor(manifest, { port: a.port, data, brain, repo }) };
    const [bin, ...args] = local.start;
    fs.mkdirSync(logDir, { recursive: true });
    const out = fs.openSync(path.join(logDir, `${name}.log`), 'a');
    fs.writeSync(out, `\n=== ${new Date().toISOString()} start\n`);
    const child = spawn(bin === 'node' ? process.execPath : bin, args, { cwd: path.join(repo, 'apps', name), env, windowsHide: true, stdio: ['ignore', out, out] });
    fs.closeSync(out);
    a.child = child; a.state = 'starting'; a.since = Date.now(); a.error = null;
    a.version = undefined;
    Promise.all([versionOf(`apps/${name}`), versionOf(`apps/${name}/package-lock.json`), versionOf(`apps/${name}/package.json`)])
      .then(([v, lock, pkg]) => { if (a.child === child) Object.assign(a, { version: v, lock, pkg }); });
    savePids();
    log(`run: ${name} started on ${a.port} (pid ${child.pid})`);
    child.on('error', (e) => { a.error = e.message; });
    child.on('exit', (code, signal) => {
      a.child = null;
      savePids();
      if (stopping || a.stopped) { a.state = 'stopped'; return; }
      a.state = 'crashed';
      a.error = `stopped with ${signal || 'code ' + code}`;
      if (Date.now() - a.since > 10 * 60_000) a.restarts = 0;
      const wait = Math.min(5 * 60_000, 5000 * 2 ** a.restarts++);
      log(`run: ${name} ${a.error}; again in ${Math.round(wait / 1000)} s`);
      a.retry = setTimeout(() => start(name), wait);
      a.retry.unref?.();
    });
  }

  function stop(name) {
    const a = apps.get(name);
    if (!a) return Promise.resolve();
    clearTimeout(a.retry);
    a.stopped = true;
    if (!a.child) { a.state = 'stopped'; return Promise.resolve(); }
    return new Promise((resolve) => {
      const c = a.child;
      const done = setTimeout(() => { try { c.kill('SIGKILL'); } catch {} resolve(); }, 8000);
      c.once('exit', () => { clearTimeout(done); resolve(); });
      try { c.kill(); } catch { resolve(); }
    });
  }

  async function restart(name, { reinstall = false } = {}) {
    await stop(name);
    const a = apps.get(name);
    a.stopped = false; a.restarts = 0;
    if (reinstall) await install(name, true);
    start(name);
  }

  async function health(name) {
    const a = apps.get(name);
    if (!a?.child || !a.port) return false;
    const h = a.manifest?.health || '/';
    const ok = await fetch(`http://127.0.0.1:${a.port}${h}`, { signal: AbortSignal.timeout(4000) })
      .then(r => r.status < 500 && (r.headers.get('x-atlas-workspace') || '') === (childEnv.ATLAS_WORKSPACE_KEY || ''), () => false);
    if (a.child) a.state = ok ? 'up' : (Date.now() - a.since < 60_000 ? 'starting' : 'not answering');
    return ok;
  }

  async function runTimers() {
    const now = new Date();
    for (const a of apps.values()) {
      const timers = (a.manifest?.local?.timers || []).map((t) => ({ ...t, id: `${a.name}:${t.post}` }));
      if (!timers.length || !a.child) continue;
      const due = dueTimers(timers, last, now);
      if (!due.length || !(await health(a.name))) continue;
      for (const t of due) {
        last[t.id] = t.at ? key(now) : now.toISOString();
        saveLast();
        log(`run: ${a.name} timer ${t.post}`);
        fetch(`http://127.0.0.1:${a.port}${t.post}`, { method: 'POST', signal: AbortSignal.timeout((t.timeoutMin || 5) * 60_000) })
          .then((r) => { if (!r.ok) log(`run: ${a.name} ${t.post} answered ${r.status}`); }, (e) => log(`run: ${a.name} ${t.post}: ${e.message}`));
      }
    }
  }

  // The git object id of a path at the clone's HEAD: '' when the path is not there, null when the
  // clone cannot be read (not a git repo). What runs is compared by it, not by what this runner
  // pulled, so a version another program pulled into the clone (Hestia) is deployed too.
  async function versionOf(rel) {
    const r = await git(repo, ['rev-parse', `HEAD:${rel}`]);
    if (r.ok) return r.out;
    return (await git(repo, ['rev-parse', 'HEAD'])).ok ? '' : null;
  }
  const selfVersion = versionOf('apps/atlas');

  // Apps running on code older than the clone's, and whether their dependencies changed.
  async function stale() {
    const out = [];
    for (const a of apps.values()) {
      if (!a.child || a.version == null) continue;
      const v = await versionOf(`apps/${a.name}`);
      if (v == null || v === a.version) continue;
      out.push({ name: a.name, reinstall: (await versionOf(`apps/${a.name}/package-lock.json`)) !== a.lock || (await versionOf(`apps/${a.name}/package.json`)) !== a.pkg });
    }
    return out;
  }

  // Takes main from GitHub into the clone and restarts what runs on older code, Atlas included.
  async function deploy() {
    const d = status.deploy;
    d.at = new Date().toISOString();
    if (fs.existsSync(path.join(repo, '.git', 'index.lock'))) { d.error = 'the clone is busy (index.lock); next time'; return 'busy'; }
    const branch = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out;
    if (branch !== 'main') { d.error = `the clone is on ${branch}, not main`; return 'off'; }
    if (!(await git(repo, ['fetch', '-q', 'origin', 'main'])).ok) { d.error = 'GitHub not reachable'; return 'offline'; }
    const head = (await git(repo, ['rev-parse', 'HEAD'])).out;
    const next = (await git(repo, ['rev-parse', 'origin/main'])).out;
    d.head = head.slice(0, 7);
    if (head !== next) {
      if (!(await git(repo, ['merge-base', '--is-ancestor', 'HEAD', 'origin/main'])).ok) { d.error = 'the clone has commits GitHub does not; not touched'; return 'diverged'; }
      const m = await git(repo, ['merge', '--ff-only', '-q', 'origin/main']);
      if (!m.ok) { d.error = 'could not fast-forward: ' + m.err.split('\n')[0]; return 'error'; }
      d.head = next.slice(0, 7);
    }
    d.error = null;
    const hit = await stale();
    const self = await selfVersion, selfNow = await versionOf('apps/atlas');
    const selfOld = self != null && selfNow != null && self !== selfNow;
    if (head === next && !hit.length && !selfOld) return 'current';
    d.last = { from: head.slice(0, 7), to: next.slice(0, 7), restarted: hit.map((h) => h.name), at: d.at };
    log(`deploy: ${head.slice(0, 7)} → ${next.slice(0, 7)}${hit.length ? '; restarting ' + hit.map((h) => h.name).join(', ') : ''}`);
    for (const h of hit) await restart(h.name, { reinstall: h.reinstall });
    if (selfOld) onSelfChanged();
    return 'deployed';
  }

  async function init() {
    for (const name of names) apps.set(name, { name, manifest: null, port: null, child: null, state: 'stopped', since: 0, restarts: 0, error: null, stopped: false });
    await clearLeftovers();
    for (const name of names) {
      if (!fs.existsSync(path.join(repo, 'apps', name, 'atlas.json'))) { apps.get(name).state = 'broken'; apps.get(name).error = 'no such app in the repo'; continue; }
      if (!(await install(name))) { apps.get(name).state = 'broken'; apps.get(name).error = 'npm ci failed'; continue; }
      start(name);
    }
  }

  async function stopAll() { stopping = true; await Promise.all([...apps.keys()].map(stop)); }

  // Installing on this machine from Atlas: the app joins the ones run here, and starts.
  async function add(name) {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error('bad app name');
    if (!fs.existsSync(path.join(repo, 'apps', name, 'atlas.json'))) throw new Error('no such app in the repo');
    if (apps.has(name) && apps.get(name).child) return;
    apps.set(name, { name, manifest: null, port: null, child: null, state: 'stopped', since: 0, restarts: 0, error: null, stopped: false });
    if (!names.includes(name)) names.push(name);
    if (!(await install(name))) { apps.get(name).state = 'broken'; apps.get(name).error = 'npm ci failed'; throw new Error('npm ci failed'); }
    start(name);
  }

  // Taking it off this machine: it stops and is no longer run here; its data stays.
  async function remove(name) {
    await stop(name);
    apps.delete(name);
    const i = names.indexOf(name);
    if (i >= 0) names.splice(i, 1);
    savePids();
  }

  function list() {
    return [...apps.values()].map((a) => ({ name: a.name, port: a.port, state: a.state, since: a.since ? new Date(a.since).toISOString() : null, error: a.error, pid: a.child?.pid || null }));
  }

  return { status, init, start, stop, restart, health, runTimers, deploy, stopAll, list, add, remove, has: (n) => apps.has(n), names: () => [...names] };
}
