// The same fence applies to timers, manual actions and the final Git push.
import path from 'node:path';
import fs from 'node:fs';
import { DATA_DIR } from './config.js';
import { planStore } from '../../talos/plans.mjs';
import { getThread } from './store.js';

export const ledger = planStore(path.join(DATA_DIR, 'talos'));
let owns = () => true;
export const setBuildOwner = fn => { owns = fn; };
export const ownsBuilds = () => owns() && !fs.existsSync(path.join(DATA_DIR, 'talos-paused'));
export const legacyBuilder = t => t?.kind === 'batch-builder' || !!t?.batchQueue;
export const planId = t => t?.talosPlan || (t?.stackOf && getThread(t.stackOf)?.talosPlan);
export function fenced(t) {
  if (legacyBuilder(t)) return true;
  const id = planId(t);
  return !!id && (!ownsBuilds() || ledger.read().find(p => p.id === id)?.status !== 'building');
}
export function assertExecution(t) {
  if (fenced(t)) throw Error('Execution is fenced. Open the plan in Talos to review its owner or recovery action.');
}
