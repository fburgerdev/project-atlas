import { randomUUID } from 'node:crypto';
import { appBranch } from './app-branch.mjs';
// Runs Project Atlas apps on this machine straight from the project-atlas clone, and deploys:
//   start     each app named in config `run`, from <repo>/apps/<app>, as a child of Atlas, with its
//             data folder from the data home (the env variable its atlas.json `local.dataEnv` names),
//             PORT, HOST=127.0.0.1 and the `local.env` lines ({port}, {data}, {brain}, {repo} filled in)
//   restart   a crashed app again after 5 s, then longer, up to 5 minutes between tries
//   timers    `local.timers` in atlas.json: { at: "06:00", post: "/api/daily" } once a day, caught up
//             at the first chance if the machine was off; { everyMin: 60, post: "/api/plays" }
//   deploy    every 5 minutes: fetch the configured branch, fast-forward the clone, restart only the apps whose folder
//             in the clone differs from what they started on (npm ci first if their package files
//             changed), whoever moved the clone. Atlas on older code than apps/atlas restarts itself
//             (exit code 75; run.cmd starts it again). Managed Hestia coordinates readiness over IPC.
// Pure parts (env, timers, which apps a change touches) are exported for the tests.

import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { supervised, lifecycleFor, transferApps } from './transfer-contracts.mjs';
import { appRuntimeFolder } from './app-runtime.mjs';
import { assertPortFree, drainChild, transferFences, transferEligibility, transferReason } from './transfer-lifecycle.mjs';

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

// Both the runner and Atlas routing must see the same effective manifest.
export function localAppManifest(repo, name, ports) {
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'apps', name, 'atlas.json'), 'utf8'));
  if (!ports) return manifest;
  if (manifest.local?.start && !Number.isInteger(ports[name])) throw Error('Missing instance port for ' + name);
  return {...manifest, port:ports[name]};
}

// A drain stops serving requests. Negotiate first, while Hestia can still serve
// the banner, accept work, and decide whether the displayed commit may interrupt it.
function notify(child, message) {
  if (child?.connected) child.send(message, () => {});
}

function offerUpdate(child, offer) {
  return new Promise((resolve, reject) => {
    const reply = msg => {
      if (msg?.atlas === 'update-decision' && msg.id === offer.id) finish(null, msg.ready === true);
    };
    const lost = () => finish(new Error('Hestia disconnected before the update decision'));
    const timer = setTimeout(() => finish(new Error('Hestia did not confirm update readiness')), 10000);
    function finish(error, ready) {
      clearTimeout(timer);
      child.off('message', reply);
      child.off('disconnect', lost);
      if (error) reject(error);
      else resolve(ready);
    }
    child.on('message', reply);
    child.once('disconnect', lost);
    try { child.send(offer, err => { if (err) finish(err); }); }
    catch (err) { finish(err); }
  });
}

export function createRunner({ repo, branch: tracked, names, ports, dataFor, brain, logDir, stateFile, pidFile = stateFile + '.pids', checkPort = (_name, port) => assertPortFree(port), launchAllowed = () => true, runtimeEnv = () => ({}), log = () => {}, onSelfChanged }) {
  const apps = new Map(); // name -> { name, manifest, port, child, state, since, restarts, error, timers }
  const status = { repo, deploy: { at: null, head: null, error: null, last: null } };
  let last = {};
  try { last = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
  const saveLast = () => { try { fs.writeFileSync(stateFile, JSON.stringify(last, null, 2)); } catch {} };
  let stopping = false;
  let initialized = false;
  const fences = transferFences(stateFile + '.transfer-fences');
  const acquired = name => stateFile + '.acquired-' + name;
  const emptyApp = name => ({ name, manifest: null, port: null, child: null, state: 'stopped', since: 0, restarts: 0, error: null, stopped: false });
  const idleWhenFenced = new Set();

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
      if (!names.includes(name) || !Number.isSafeInteger(pid) || pid <= 0) continue;
      if (fences.held(name)) continue;
      if (supervised(name)) {
        // A supervised app drains on IPC disconnect. Its HTTP listener can close
        // before the final write. Wait for the process itself, including on Windows.
        const alive = () => {
          if (!Number.isSafeInteger(pid) || pid <= 0) return false;
          try { process.kill(pid, 0); return true; }
          catch (e) { return e.code !== 'ESRCH'; }
        };
        const until = Date.now() + 15000;
        while (alive() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 100));
        if (alive()) {
          fences.hold(name);
          apps.get(name).error = 'Cannot verify exit of previous ' + name + ' process';
          log('run:', name, 'fenced because its previous process may still be writing');
        }
        continue;
      }
      const line = (await commandLine(pid)).toLowerCase();
      if (!line || !line.includes('node')) continue;
      if (process.platform !== 'win32') {
        // Linux may have reassigned a stale PID to a different Node application.
        const cwd = await fs.promises.realpath('/proc/' + pid + '/cwd').catch(() => null);
        if (!cwd || cwd !== await fs.promises.realpath(path.join(repo,'apps',name)).catch(() => null)) continue;
      }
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
    return localAppManifest(repo, name, ports);
  }

  function npm(cwd, args) {
    return new Promise((resolve) => {
      const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd, shell: process.platform === 'win32', windowsHide: true, stdio: 'ignore' });
      child.on('error', () => resolve(false));
      child.on('exit', (code) => resolve(code === 0));
    });
  }

  async function install(name, force = false, ignoreScripts = false) {
    const cwd = path.join(repo, 'apps', name);
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    if (!Object.keys(pkg.dependencies || {}).length) return true;
    if (!force && fs.existsSync(path.join(cwd, 'node_modules'))) return true;
    log(`run: ${name}: npm ci`);
    const command = fs.existsSync(path.join(cwd, 'package-lock.json')) ? 'ci' : 'install';
    return npm(cwd, [command, '--omit=dev', '--no-audit', '--no-fund', ...(ignoreScripts ? ['--ignore-scripts'] : [])]);
  }

  async function start(name) {
    const a = apps.get(name);
    if (!a || a.child || stopping) return;
    if (fences.held(name)) { a.state = 'fenced'; return; }
    // The owner check can contact the director. A concurrent stop, removal or
    // transfer fence must still win when its reply arrives.
    const attempt = a.launch = Symbol();
    try {
      if (!await launchAllowed(name)) throw new Error('App launch denied by ownership');
    } catch (error) {
      if (a.launch === attempt) { a.state = 'fenced'; a.error = error.message; }
      return;
    }
    if (apps.get(name) !== a || a.launch !== attempt || a.child || a.stopped || stopping || fences.held(name)) return;
    let manifest;
    try { manifest = a.manifest = manifestOf(name); } catch (e) { a.state = 'broken'; a.error = 'atlas.json: ' + e.message; return; }
    const local = manifest.local || {};
    if (!local.start) { a.state = 'broken'; a.error = 'atlas.json has no local.start'; return; }
    a.port = manifest.port;
    if (ports) {
      try { await assertPortFree(a.port); }
      catch (error) { a.state = 'broken'; a.error = error.message; return; }
      if (a.launch !== attempt || a.stopped || stopping || fences.held(name)) return;
    }
    const data = appRuntimeFolder(path.dirname(stateFile), name, dataFor);
    const env = { ...process.env, ...envFor(manifest, { port: a.port, data, brain, repo }), ...runtimeEnv(name) };
    const [bin, ...args] = local.start;
    fs.mkdirSync(logDir, { recursive: true });
    const out = fs.openSync(path.join(logDir, `${name}.log`), 'a');
    fs.writeSync(out, `\n=== ${new Date().toISOString()} start\n`);
    const ipc = supervised(name) && manifest.transfer?.lifecycle === lifecycleFor(name);
    if (ipc && name === 'hestia') env.ATLAS_UPDATE_IPC = '1';
    const child = spawn(bin === 'node' ? process.execPath : bin, args, { cwd: path.join(repo, 'apps', name), env, windowsHide: true, stdio: ipc ? ['ignore', out, out, 'ipc'] : ['ignore', out, out] });
    a.ipcReady = false;
    if (ipc) child.on('message', msg => {
      if (a.child !== child) return;
      if (msg?.atlas === 'ready') a.ipcReady = true;
      if (name === 'hestia' && msg?.atlas === 'update-check' && a.ipcReady && !a.stopped && !stopping) {
        const done = outcome => notify(child, {atlas:'update-result', id:msg.id, outcome});
        deploy().then(result => done(({current:'current', deployed:'current', offline:'offline',
          busy:'busy', waiting:'busy'})[result] || 'error'), () => done('error'));
      }
    });
    fs.closeSync(out);
    a.child = child; a.state = 'starting'; a.since = Date.now(); a.error = null;
    a.version = a.revision = undefined;
    a.paths = runtimePaths(name,args[0]);
    Promise.all([runtimeVersion(a.paths), versionOf(`apps/${name}/package-lock.json`), versionOf(`apps/${name}/package.json`), git(repo, ['rev-parse', 'HEAD'])])
      .then(([v, lock, pkg, head]) => { if (a.child === child) Object.assign(a, { version: v, lock, pkg, revision: head.ok ? head.out : null }); });
    savePids();
    log(`run: ${name} started on ${a.port} (pid ${child.pid})`);
    child.on('error', (e) => {
      a.error = e.message;
      // A spawn failure has no exit event. Leave the app retryable.
      if (!child.pid && a.child === child) {
        a.child = null;
        a.state = 'broken';
        savePids();
      }
    });
    child.on('exit', (code, signal) => {
      if (a.child !== child) return;
      a.child = null;
      savePids();
      if (fences.held(name)) { a.state = 'fenced'; return; }
      if (stopping || a.stopped) { a.state = 'stopped'; return; }
      a.state = 'crashed';
      a.error = `stopped with ${signal || 'code ' + code}`;
      if (Date.now() - a.since > 10 * 60_000) a.restarts = 0;
      const wait = Math.min(5 * 60_000, 5000 * 2 ** a.restarts++);
      log(`run: ${name} ${a.error}; again in ${Math.round(wait / 1000)} s`);
      a.retry = setTimeout(() => start(name), wait);
      a.retry.unref?.();
    });
    return child;
  }

  function stop(name, deployment) {
    const a = apps.get(name);
    if (!a) return Promise.resolve();
    a.launch = null;
    clearTimeout(a.retry);
    a.stopped = true;
    if (a.drain) return a.drain;
    if (fences.held(name) && a.child) return transfer.quiesce(name);
    if (!a.child) { a.state = 'stopped'; return Promise.resolve(); }
    if (a.child.send && supervised(name)) {
      a.drain = drainChild(a.child, undefined, deployment).finally(() => { a.drain = null; });
      return a.drain;
    }
    return new Promise((resolve) => {
      const c = a.child;
      const done = setTimeout(() => { try { c.kill('SIGKILL'); } catch {} resolve(); }, 8000);
      c.once('exit', () => { clearTimeout(done); resolve(); });
      try { c.kill(); } catch { resolve(); }
    });
  }

  async function restart(name, { reinstall = false, deployment } = {}) {
    if (fences.held(name)) return;
    await stop(name, deployment);
    const a = apps.get(name);
    a.stopped = false; a.restarts = 0;
    if (reinstall) await install(name, true);
    await start(name);
  }

  async function health(name) {
    const a = apps.get(name);
    if (!a?.child || !a.port) return false;
    const h = a.manifest?.health || '/';
    const ok = await fetch(`http://127.0.0.1:${a.port}${h}`, { signal: AbortSignal.timeout(4000) }).then((r) => supervised(name) ? r.ok : r.status < 500, () => false);
    if (a.child) a.state = ok ? 'up' : (Date.now() - a.since < 60_000 ? 'starting' : 'not answering');
    return ok;
  }

  async function runTimers(include = () => true) {
    const pending = [];
    const now = new Date();
    for (const a of apps.values()) {
      const timers = (a.manifest?.local?.timers || []).map((t) => ({ ...t, id: `${a.name}:${t.post}` }));
      if (!include(a.name) || !timers.length || !a.child || fences.held(a.name)) continue;
      const due = dueTimers(timers, last, now);
      if (!due.length || !(await health(a.name))) continue;
      for (const t of due) {
        if (fences.held(a.name)) break;
        last[t.id] = t.at ? key(now) : now.toISOString();
        saveLast();
        log(`run: ${a.name} timer ${t.post}`);
        pending.push(fetch(`http://127.0.0.1:${a.port}${t.post}`, { method: 'POST', signal: AbortSignal.timeout((t.timeoutMin || 5) * 60_000) })
          .then((r) => { if (!r.ok) log(`run: ${a.name} ${t.post} answered ${r.status}`); }, (e) => log(`run: ${a.name} ${t.post}: ${e.message}`)));
      }
    }
    await Promise.all(pending);
  }

  // A worker also loads code owned by other apps (e.g. Hestia imports
  // Hermes classification). Track literal relative JS imports from the
  // entry point, including re-exports. Never execute a module to inspect it.
  function runtimePaths(name, entry) {
    const folder = 'apps/' + name;
    const visited = new Set();
    function visit(file) {
      if (!file.startsWith('apps/') || visited.has(file) || !/\.m?js$/.test(file)) return;
      visited.add(file);
      let source;
      try { source = fs.readFileSync(path.join(repo,file),'utf8'); }
      catch { return; }
      for (const match of source.matchAll(/\b(?:from\s+|import\s*\(?\s*)['"](\.{1,2}\/[\w./-]+\.m?js)['"]/g))
        visit(path.posix.join(path.posix.dirname(file),match[1]));
    }
    if (entry) visit(path.posix.join(folder,entry));
    return [folder,...[...visited].filter(file => !file.startsWith(folder+'/'))];
  }
  async function runtimeVersion(paths, ref = 'HEAD') {
    const result = await git(repo, ['ls-tree',ref,'--',...paths]);
    return result.ok ? result.out : null;
  }

  // The git object id of a path at the clone's HEAD: '' when the path is not there, null when the
  // clone cannot be read (not a git repo). What runs is compared by it, not by what this runner
  // pulled, so a version another program pulled into the clone (Hestia) is deployed too.
  async function versionOf(rel, ref = 'HEAD') {
    const r = await git(repo, ['rev-parse', `${ref}:${rel}`]);
    if (r.ok) return r.out;
    return (await git(repo, ['rev-parse', 'HEAD'])).ok ? '' : null;
  }
  const selfPaths = runtimePaths('atlas','server.mjs');
  const selfVersion = runtimeVersion(selfPaths);
  git(repo, ['rev-parse', 'HEAD']).then(head => { if (head.ok) status.revision = head.out; });

  // Apps running on code older than the clone's, and whether their dependencies changed.
  async function stale(ref) {
    const out = [];
    for (const a of apps.values()) {
      if ((!a.child && !a.retryDeploy) || a.version == null || fences.held(a.name)) continue;
      const v = await runtimeVersion(a.paths, ref);
      if (v == null || (v === a.version && !a.retryDeploy)) continue;
      out.push({ name: a.name, reinstall: (await versionOf(`apps/${a.name}/package-lock.json`, ref)) !== a.lock || (await versionOf(`apps/${a.name}/package.json`, ref)) !== a.pkg });
    }
    return out;
  }

  // Takes the configured branch from GitHub into the clone and restarts what runs on older code, Atlas included.
  // A manual deploy can overlap the five-minute timer while a worker is draining.
  let deploying;
  function deploy() {
    return deploying ??= deployOnce().finally(() => { deploying = undefined; });
  }
  async function deployOnce() {
    const d = status.deploy;
    d.at = new Date().toISOString();
    if (fs.existsSync(path.join(repo, '.git', 'index.lock'))) { d.error = 'the clone is busy (index.lock); next time'; return 'busy'; }
    const branch = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out;
    const expected = d.branch = appBranch(tracked);
    if (branch !== expected) { d.error = `the clone is on ${branch}, not ${expected}`; return 'off'; }
    const remote = 'refs/remotes/origin/'+expected;
    if (!(await git(repo, ['fetch', '-q', 'origin', '+refs/heads/'+expected+':'+remote])).ok) { d.error = 'Cannot fetch origin/'+expected; return 'offline'; }
    const head = (await git(repo, ['rev-parse', 'HEAD'])).out;
    const next = (await git(repo, ['rev-parse', remote])).out;
    d.head = head.slice(0, 7);
    if (!/^[a-f0-9]{40,64}$/.test(next)) return 'error';
    if (head !== next && !(await git(repo, ['merge-base', '--is-ancestor', 'HEAD', next])).ok) {
      d.error = 'the clone has commits GitHub does not; not touched';
      return 'diverged';
    }
    d.error = null;
    // Inspect the incoming tree before changing static files or restarting any
    // dependency. Also covers a checkout already advanced by another process.
    const hit = await stale(next);
    const self = await selfVersion, selfNow = await runtimeVersion(selfPaths, next);
    const selfOld = self != null && selfNow != null && self !== selfNow;
    const hestia = apps.get('hestia');
    const child = hestia?.child;
    const affectsHestia = hit.some(h => h.name === 'hestia') || (selfOld && onSelfChanged);
    let deployment;
    try {
      if (child && affectsHestia) {
        if (!hestia.ipcReady || hestia.stopped || fences.held('hestia')) return 'busy';
        deployment = randomUUID();
        const subject = (await git(repo, ['show', '-s', '--format=%s', next])).out.slice(0,200);
        const ready = await offerUpdate(child, {atlas:'update-offer', id:deployment, target:next, subject});
        if (!ready) {
          log('deploy: Hestia is working, waiting for its update decision');
          return 'waiting';
        }
        if (stopping || child !== hestia.child || hestia.stopped || fences.held('hestia')) return 'busy';
      } else if (child) notify(child, {atlas:'update-clear'});
      if (head !== next) {
        const m = await git(repo, ['merge', '--ff-only', '-q', next]);
        if (!m.ok) { d.error = 'could not fast-forward: ' + m.err.split('\n')[0]; return 'error'; }
        d.head = next.slice(0, 7);
      }
      if (head === next && !hit.length && !selfOld) return 'current';
      d.last = { from: head.slice(0, 7), to: next.slice(0, 7), restarted: hit.map((h) => h.name), at: d.at };
      log(`deploy: ${head.slice(0, 7)} → ${next.slice(0, 7)}${hit.length ? '; restarting ' + hit.map((h) => h.name).join(', ') : ''}`);
      // The launcher starts every owned worker again after an Atlas update.
      // Avoid starting syncs just to drain them immediately a second time.
      // A changed package still needs the old runner's dependency comparison.
      for (const h of hit) {
        if (selfOld && onSelfChanged && !h.reinstall) continue;
        const app = apps.get(h.name);
        if (!app || fences.held(h.name)) continue;
        try {
          if (selfOld && onSelfChanged && h.name === 'hestia') {
            await stop(h.name, deployment);
            await install(h.name, true);
          } else await restart(h.name, { reinstall: h.reinstall, deployment:h.name === 'hestia' ? deployment : undefined });
          delete app.retryDeploy;
        } catch (error) {
          // A late exit after the drain timeout leaves no child to compare.
          // Retry through the usual ownership and launch checks on the next poll.
          app.retryDeploy = true;
          d.error = 'Could not restart ' + h.name + ': ' + error.message;
          throw error;
        }
      }
      if (selfOld && onSelfChanged) {
        onSelfChanged(deployment);
        deployment = undefined; // shutdown owns the permit now
      }
      return 'deployed';
    } finally {
      if (deployment) notify(child, {atlas:'update-cancel', id:deployment});
    }
  }

  async function init(include = () => true) {
    for (const app of transferApps)
      if (fs.existsSync(acquired(app)) && !names.includes(app)) names.push(app);
    for (const name of names) apps.set(name, emptyApp(name));
    if (!ports) await clearLeftovers(); // named instances refuse occupied ports and never kill stale PIDs
    for (const name of names) {
      if (!include(name)) continue;
      if (fences.held(name)) { apps.get(name).state = 'fenced'; continue; }
      if (!fs.existsSync(path.join(repo, 'apps', name, 'atlas.json'))) { apps.get(name).state = 'broken'; apps.get(name).error = 'no such app in the repo'; continue; }
      if (!(await install(name))) { apps.get(name).state = 'broken'; apps.get(name).error = 'npm ci failed'; continue; }
      await start(name);
    }
    initialized = true;
  }

  async function stopAll(deployment) {
    stopping = true;
    await Promise.all([...apps.keys()].map(name => stop(name, name === 'hestia' ? deployment : undefined)));
  }

  // Installing on this machine from Atlas: the app joins the ones run here, and starts.
  async function add(name) {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error('bad app name');
    if (fences.held(name)) throw new Error('App launch fenced by transfer');
    if (!await launchAllowed(name)) throw new Error('App installation denied by ownership');
    if (!fs.existsSync(path.join(repo, 'apps', name, 'atlas.json'))) throw new Error('no such app in the repo');
    if (apps.has(name) && apps.get(name).child) return;
    apps.set(name, emptyApp(name));
    if (!names.includes(name)) names.push(name);
    if (!(await install(name))) { apps.get(name).state = 'broken'; apps.get(name).error = 'npm ci failed'; throw new Error('npm ci failed'); }
    await start(name);
    if (apps.get(name).state === 'fenced') throw new Error(apps.get(name).error || 'App launch denied by ownership');
  }

  // Taking it off this machine: it stops and is no longer run here; its data stays.
  async function remove(name) {
    if (fences.held(name)) throw new Error('App is fenced by transfer');
    await stop(name);
    if (supervised(name)) fs.rmSync(acquired(name), { force: true });
    apps.delete(name);
    const i = names.indexOf(name);
    if (i >= 0) names.splice(i, 1);
    savePids();
  }

  function list() {
    return [...apps.values()].map((a) => ({ name: a.name, port: a.port, state: a.state, since: a.since ? new Date(a.since).toISOString() : null, error: a.error, revision: a.child?.pid ? a.revision : null, pid: a.child?.pid || null }));
  }

  function inspect(name) {
    const a = apps.get(name);
    let reason, unit;
    if (!initialized || stopping) reason = 'Runner is starting or shutting down';
    else if (!a && !supervised(name)) reason = 'App is outside the configured Atlas runner';
    else {
      try { ({reason, unit} = transferEligibility(name, manifestOf(name))); }
      catch { reason = 'App manifest is unavailable'; }
    }
    const starting = !reason && !!a?.child && !a.ipcReady;
    if (starting) reason = 'App has not acknowledged supervised startup';
    return { supported: !reason, reason, ...(unit && {unit}), running: !!a?.child, starting, fenced: fences.held(name) };
  }

  const transfer = {
    inspect,
    async verifyStarted(name, role = 'Target') {
      const app = apps.get(name);
      const child = app?.child;
      const deadline = Date.now() + 15000;
      while (child && child === app.child && !app.ipcReady && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 50));
      if (!child || child !== app.child || !app.ipcReady || !(await health(name)))
        throw new Error(role + ' app startup was not verified');
    },
    async prepare(name) {
      const state = inspect(name);
      if (!state.supported) throw new Error(state.reason);
      if (!state.running) {
        await checkPort(name, manifestOf(name).port);
        if (!await install(name)) throw new Error('Target app dependencies are unavailable');
      }
    },
    fence(name) {
      const state = inspect(name);
      if (!state.supported) throw new Error(state.reason);
      if (!state.fenced) {
        fences.hold(name);
        if (!state.running) idleWhenFenced.add(name);
      }
      if (!apps.has(name)) apps.set(name, emptyApp(name));
      clearTimeout(apps.get(name).retry);
    },
    async quiesce(name) {
      if (!fences.held(name)) throw new Error('Fence the app before quiescing it');
      if (transferReason(name, manifestOf(name))) throw new Error('Unsupported app lifecycle');
      if (!apps.has(name)) apps.set(name, emptyApp(name));
      const a = apps.get(name);
      if (!fences.drained(name)) {
        if (a.child) {
          if (!a.ipcReady) throw new Error('Unverified app process');
          await (a.drain ??= drainChild(a.child).finally(() => { a.drain = null; }));
        } else if (!idleWhenFenced.has(name)) throw new Error('Previous app drain could not be verified');
        await checkPort(name, manifestOf(name).port);
        fences.finish(name);
        idleWhenFenced.delete(name);
      } else await checkPort(name, manifestOf(name).port);
      a.state = 'fenced';
    },
    async activate(name) {
      const state = inspect(name);
      if (!state.supported) throw new Error(state.reason);
      if (state.running && !state.fenced) return;
      if (!state.fenced || !fences.drained(name)) throw new Error('Activation requires a verified drain');
      await checkPort(name, manifestOf(name).port);
      if (!apps.has(name)) apps.set(name, emptyApp(name));
      const a = apps.get(name);
      if (stopping) throw new Error('Runner is shutting down');
      a.stopped = false;
      if (!names.includes(name)) {
        fs.writeFileSync(acquired(name), '', { flush: true });
        names.push(name);
      }
      fences.release(name);
      let launched;
      try {
        launched = await start(name);
        await transfer.verifyStarted(name);
      } catch (error) {
        fences.hold(name);
        clearTimeout(a.retry);
        if (a.child && a.ipcReady) await transfer.quiesce(name);
        else if (!launched && !a.child) {
          await checkPort(name, manifestOf(name).port);
          fences.finish(name);
        }
        throw error;
      }
    },
  };
  return { transfer, status, init, start, stop, restart, health, runTimers, deploy, stopAll, list, add, remove,
    installDependencies: name => install(name, false, true), has: (n) => apps.has(n), names: () => [...names] };
}
