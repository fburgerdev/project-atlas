// Run from the bootstrap checkout while the old writers are quiet. Keep this
// private, machine-local copy outside the checkout and all synchronized folders.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DATA_DIR } from '../hestia/server/config.js';

export function backup(data, destination) {
  const root = fs.realpathSync(data);
  const configFile = path.join(root, 'config.json');
  const config = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {};
  const roots = [...new Set([root, ...['reposDir','worktreesDir','sharedDir'].map(k => config[k])
    .filter(p => p && fs.existsSync(p)).map(p => fs.realpathSync(p))])];
  const within = (a, b) => { const rel = path.relative(a, b); return !rel || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)); };
  const dest = path.join(fs.realpathSync(path.dirname(destination)), path.basename(destination));
  if (roots.some(p => within(p, dest))) throw Error('Choose a backup directory outside the data and repository folders.');
  fs.mkdirSync(dest, { mode: 0o700 });
  const inventory = [];
  for (const [i, source] of roots.filter(p => !roots.some(other => other !== p && within(other, p))).entries()) {
    const copy = 'root-' + i;
    fs.cpSync(source, path.join(dest, copy), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, errorOnExist: true, force: false });
    inventory.push({ source, copy });
  }
  // An interrupted copy has no manifest and cannot be mistaken for a backup.
  fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify({ data: root, created: new Date().toISOString(), inventory }, null, 2), { mode: 0o600, flush: true });
  return dest;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const destination = process.argv[2] || path.join(path.dirname(DATA_DIR), 'talos-backup-' + Date.now());
  console.log(backup(DATA_DIR, path.resolve(destination)));
}
