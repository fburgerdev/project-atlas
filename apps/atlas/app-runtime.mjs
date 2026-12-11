import fs from 'node:fs';
import path from 'node:path';

// Athena's encrypted transfer branch carries its live data. Once paired,
// its runtime must not write into either director checkpoint checkout.
export function appRuntimeFolder(atlasDir, name, dataFor) {
  if (name !== 'athena' || !fs.existsSync(path.join(atlasDir, 'director-paired'))) return dataFor(name);
  const parent = path.join(atlasDir, 'paired-apps');
  const dest = path.join(parent, name);
  if (fs.existsSync(dest)) return dest;
  const previous = dataFor(name);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const staging = fs.mkdtempSync(path.join(parent, '.athena-'));
  try {
    if (fs.existsSync(previous)) fs.cpSync(previous, staging, { recursive: true, filter: source => {
      if (fs.lstatSync(source).isSymbolicLink()) throw new Error('Linked Athena storage cannot be migrated');
      return true;
    } });
    fs.renameSync(staging, dest);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  return dest;
}
