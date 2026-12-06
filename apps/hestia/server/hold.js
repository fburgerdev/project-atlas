// Hold everything: a thread working on the Atlas app makes the whole app quiet, for work
// that needs nothing else running (renaming many repos, a migration across apps).
//
// Florian, 06-12-2026: Atlas is the bootstrapper and the preparer, so only it may hold
// everything. A thread may take the hold only while its turn holds the Atlas repo
// (`config.atlasRepo`, default fburgerdev/project-atlas, where Atlas lives in apps/atlas); other threads do not get the tool at
// all. While held (gate.js, reason 'hold'): what runs finishes, everything new waits as
// it does for "Lock for update", and only the holder and its stack's subthreads start.
// The hold ends with the holder's turn (not while it only waits for its stack), with a
// restart, or when Claude lets it go; no time limit (his buttons).

import { log } from './config.js';
import * as gate from './gate.js';

let config = {};
let deps = {
  getThread: () => null,
  holdsRepo: () => false, // (full, threadId) => this turn holds that repo
  waitsFor: () => [], // (exempt: (thread) => bool) => [{ title }] what still runs besides the holder
};

export function initHold(cfg, given = {}) {
  config = cfg || {};
  deps = { ...deps, ...given };
}

export const atlasRepo = () => String(config.atlasRepo || 'fburgerdev/project-atlas');
const sameRepo = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

// Whether a thread gets the tool at all: one that works on the Atlas app (its repo, or a
// thread of the Atlas area that may open it). Subthreads and brain updates never do.
export function offered(thread) {
  if (!thread || thread.stackOf || thread.filesItself) return false;
  return sameRepo(thread.repo, atlasRepo()) || thread.project === String(config.atlasProject || 'Project Atlas');
}

// Why this thread may not take the hold now, or '' when it may.
export function refusal(thread) {
  if (!offered(thread)) return 'Only a thread working on the Atlas app can hold everything.';
  if (!deps.holdsRepo(atlasRepo(), thread.id)) return `Open ${atlasRepo()} with open_repo first: only a turn working in the Atlas app can hold everything.`;
  const r = gate.reason();
  if (r && r !== 'hold') return `The app is locked for the ${r} already; try again once that is through.`;
  if (r === 'hold' && gate.holder() !== thread.id) return 'Another thread holds everything already.';
  return '';
}

const exemptFor = (owner) => (t) => Boolean(t && (t.id === owner || t.stackOf === owner));

// Takes the hold and waits until nothing else runs, up to `waitMs`. Calling it again in
// the same turn keeps the hold and waits again.
export async function take(threadId, { signal, waitMs = Number(config.holdWaitMs ?? 10 * 60_000), pollMs = Number(config.holdPollMs ?? 1000) } = {}) {
  const thread = deps.getThread(threadId);
  const why = refusal(thread || { id: threadId });
  if (why) throw new Error(why);
  if (gate.holder() !== threadId) {
    gate.lockFor('hold', { owner: threadId });
    log(`hold: "${thread.title}" holds everything; nothing else starts until its turn ends`);
  }
  const end = Date.now() + Math.max(0, waitMs);
  for (;;) {
    const left = deps.waitsFor(exemptFor(threadId));
    if (!left.length) return { quiet: true, waitsFor: [] };
    if (signal?.aborted || Date.now() >= end) return { quiet: false, waitsFor: left };
    await new Promise((r) => setTimeout(r, Math.max(10, pollMs)));
  }
}

// The holder's turn ended (runner.js): everything that waited starts again.
export function turnEnded(threadId) {
  if (!gate.release(threadId)) return false;
  log(`hold: released by the end of the turn of ${deps.getThread(threadId)?.title || threadId}`);
  return true;
}

export function releaseFor(threadId) {
  if (!gate.release(threadId)) return false;
  log(`hold: let go by ${deps.getThread(threadId)?.title || threadId}`);
  return true;
}
