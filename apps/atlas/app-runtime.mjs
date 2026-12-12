import { contractFor, supportsTransferData } from './transfer-contracts.mjs';
import fs from 'node:fs';
import path from 'node:path';

// Encrypted transfer branches carry live app data. Once paired,
// the runtime must not write into either director checkpoint checkout.
export function appRuntimeFolder(atlasDir, name, dataFor, {seed = true} = {}) {
  if (!supportsTransferData(name) || contractFor(name).privateProfile || !fs.existsSync(path.join(atlasDir, 'director-paired'))) return dataFor(name);
  const parent = path.join(atlasDir, 'paired-apps');
  const dest = path.join(parent, name);
  if (fs.existsSync(dest)) return dest;
  const previous = dataFor(name);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const staging = fs.mkdtempSync(path.join(parent, '.' + name + '-'));
  try {
    // Only the original runner imports the checkpoint. A newly prepared
    // target has a replica, which may lag behind the owner's live state.
    if (seed && fs.existsSync(previous)) fs.cpSync(previous, staging, { recursive: true, filter: source => {
      if (fs.lstatSync(source).isSymbolicLink()) throw new Error('Linked app storage cannot be migrated');
      return true;
    } });
    fs.renameSync(staging, dest);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  return dest;
}
