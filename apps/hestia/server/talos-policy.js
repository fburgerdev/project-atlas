import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { ownsBuilds } from './buildguard.js';

const file = path.join(DATA_DIR, 'talos', 'merge-policy.json');

export function mergePolicy() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) {
    if (err.code === 'ENOENT') return { default: 'auto', overrides: {} };
    throw err;
  }
}

export function effectivePolicy(repo, policy = mergePolicy()) {
  return policy.overrides[repo.toLowerCase()] ?? policy.default;
}

export function updatePolicy({ repo, mode }) {
  if (!ownsBuilds()) throw Error('Only the active Talos owner can change merge settings.');
  const policy = mergePolicy();
  if (repo === undefined) {
    if (!['auto', 'manual'].includes(mode)) throw Error('Choose Auto or Manual.');
    policy.default = mode;
  } else {
    if (typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw Error('Give the full repository name.');
    if (!['auto', 'manual', 'inherit'].includes(mode)) throw Error('Choose Auto, Manual or Inherit.');
    if (mode === 'inherit') delete policy.overrides[repo.toLowerCase()];
    else policy.overrides[repo.toLowerCase()] = mode;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(policy, null, 2), { mode: 0o600, flush: true });
  fs.renameSync(tmp, file);
  return policy;
}
