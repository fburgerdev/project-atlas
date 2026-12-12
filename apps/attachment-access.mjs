import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';

// Co-located owners share a device-private key. A remote pair provisions its
// own secret outside the data checkout on both endpoints.
export function attachmentKey() {
  if (process.env.ATLAS_ATTACHMENT_KEY) return process.env.ATLAS_ATTACHMENT_KEY;
  const dir = process.env.ATLAS_PRIVATE_DIR || path.join(os.homedir(),'.config','atlas');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const file = path.join(dir,'attachment.key');
  try { fs.writeFileSync(file,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const key = fs.readFileSync(file,'utf8').trim();
  if (key.length !== 64) throw Error('Attachment key unavailable');
  return key;
}
export const storageDevice = process.env.ATLAS_DEVICE_ID || os.hostname().toLowerCase().replace(/[^a-z0-9-]/g,'-');
