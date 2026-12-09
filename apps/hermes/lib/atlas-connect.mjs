// Device handovers for the sorting model and Microsoft app registration.
// Gmail has a separate broker and no token reader in Hermes.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DIR = process.env.ATLAS_CONNECTIONS_DIR || path.join(os.homedir(), '.config', 'atlas', 'connections');
const read = (f) => { try { return JSON.parse(readFileSync(path.join(DIR, f), 'utf8')); } catch { return null; } };

export function connection(name) {
  const direct = /^[a-z0-9-]+$/.test(name) ? read(`${name}.json`) : null;
  if (direct) return direct;
  const ids = read('index.json')?.[name] || [];
  for (const id of ids) { const c = read(`${id}.json`); if (c) return c; }
  return null;
}
