// Helpers for desktop apps (atlas.json "local.install"), which Atlas builds and installs on this machine.
import { existsSync, readFileSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';

// The dev dependencies of the app in `dir` that are not in its node_modules. A desktop app is
// packaged here, so it needs them; the runner's npm ci --omit=dev leaves them out.
export function missingDevDeps(dir) {
  let pkg;
  try { pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { return []; }
  return Object.keys(pkg.devDependencies || {}).filter((d) => !existsSync(path.join(dir, 'node_modules', d, 'package.json')));
}

// Expands %NAME% (Windows) and $NAME / ${NAME} in a path from atlas.json "local.installed".
export function expandEnv(p, env = process.env) {
  return String(p)
    .replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (m, k) => env[k] ?? m)
    .replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (m, k) => env[k] ?? m);
}

function runStep(bin, args, cwd, line) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, shell: process.platform === 'win32', windowsHide: true });
    const out = (b) => String(b).split(/\r?\n/).filter((x) => x.trim()).slice(-3).forEach((x) => line(x.slice(0, 200)));
    child.stdout.on('data', out); child.stderr.on('data', out);
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${bin} ${args.join(' ')} stopped with code ${code}`))));
  });
}

// Builds and installs a desktop app from its folder in the repo: its build tools first if they are
// missing, then the manifest's "local.install" command.
export async function buildDesktop({ cwd, install, line = () => {} }) {
  if (missingDevDeps(cwd).length) {
    line(`npm ci in ${path.basename(cwd)} (its build tools are missing)`);
    await runStep('npm', ['ci', '--no-audit', '--no-fund'], cwd, line);
  }
  line(`installing with ${install.join(' ')}`);
  await runStep(install[0], install.slice(1), cwd, line);
}

// Whether the installed program is open now (a running program cannot be replaced on Windows).
export function isRunning(exe) {
  const name = path.basename(String(exe || ''));
  if (!name) return Promise.resolve(false);
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 15000 }, (err, out) =>
        resolve(!err && String(out).toLowerCase().includes(`"${name.toLowerCase()}"`)));
    } else {
      execFile('pgrep', ['-f', String(exe)], { timeout: 15000 }, (err) => resolve(!err));
    }
  });
}

// What to do with an installed desktop app, by the version of its folder in the clone (git tree id),
// the version it was last built from, and whether it is open:
//   record  nothing known yet: the installed build counts as this version (no rebuild at first sight)
//   current built from this version
//   wait    newer code, but the program is open: built once it is closed
//   build   newer code and closed: build and install it now
export function desktopPlan({ version, built, running }) {
  if (!version) return 'current';
  if (!built) return 'record';
  if (built === version) return 'current';
  return running ? 'wait' : 'build';
}
