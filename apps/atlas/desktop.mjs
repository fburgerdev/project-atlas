// Helpers for desktop apps (atlas.json "local.install"), which Atlas builds and installs on this machine.
import { existsSync, readFileSync } from 'node:fs';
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
