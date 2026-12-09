import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Athena's credential is only for local Hermes feed and evidence reads.
export function hermesHeaders(base) {
  const headers = process.env.HERMES_KEY ? { 'x-hermes-key': process.env.HERMES_KEY } : {};
  const url = new URL(base);
  if (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)) {
    const dir = process.env.ATLAS_GMAIL_ACCESS_DIR || path.join(os.homedir(), '.config', 'atlas', 'gmail-access');
    try { headers['x-atlas-athena'] = readFileSync(path.join(dir, 'athena.key'), 'utf8').trim(); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return headers;
}
