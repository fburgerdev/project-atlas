// Runs `npm test` in every app and package folder, one after another.
// `node scripts/test-all.mjs atlas lyra` runs only the folders named.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const folders = ['apps', 'packages'].flatMap((dir) =>
  readdirSync(path.join(root, dir), { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(root, dir, e.name, 'package.json')))
    .map((e) => path.join(dir, e.name)));

const wanted = process.argv.slice(2);
if (wanted[0] === '--list') {
  console.log(JSON.stringify(folders.map(folder => folder.split(path.sep).join('/'))));
  process.exit(0);
}
const run = wanted.length ? folders.filter((f) => wanted.includes(path.basename(f))) : folders;

const failed = [];
for (const folder of run) {
  const cwd = path.join(root, folder);
  console.log(`\n=== ${folder}`);
  if (existsSync(path.join(cwd, 'package-lock.json')) && !existsSync(path.join(cwd, 'node_modules'))) {
    console.log(`Installing locked dependencies for ${folder}`);
    const install = spawnSync('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'], { cwd, stdio: 'inherit', shell: true, env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' } });
    if (install.status !== 0) {
      failed.push(folder);
      continue;
    }
  }
  const r = spawnSync('npm', ['test'], { cwd, stdio: 'inherit', shell: true });
  if (r.status !== 0) failed.push(folder);
}
console.log(failed.length ? `\nFailed: ${failed.join(', ')}` : `\nAll ${run.length} passed.`);
process.exit(failed.length ? 1 : 0);
