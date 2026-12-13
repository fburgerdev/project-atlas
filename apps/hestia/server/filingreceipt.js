// The vault commit and Hestia's checkpoints live in different repositories.
// Record enough metadata to finish the latter if Hestia stops between them.
// The transcript, pad contents and private message bodies stay out of the receipt.
import { createHash, randomUUID } from 'node:crypto';
import { git, gitOk } from './git.js';

const digest = text => createHash('sha256').update(text).digest('hex');
export const marker = receipt => 'Hestia-Batch: ' + receipt.token;

export function makeReceipt(batch, questions) {
  const { id, pressedAt, mailCount, mailRead, mailAccount, waRead, cardCount, echoKnowledge } = batch;
  return {
    id, token: randomUUID(), pressedAt, mailCount, mailRead, mailAccount, waRead, cardCount, echoKnowledge,
    waDeferred: batch.waDeferred, hasQuestions: Boolean(questions),
    changed: batch.changed.map(({ thread, count }) => ({ thread: { id: thread.id, deferred: thread.deferred }, count })),
    ...(batch.notes.trim() && { pad: { length: batch.notes.length, digest: digest(batch.notes) } }),
  };
}

export async function committedBatch(root, branch, pending, notes) {
  const receipt = pending?.brainReceipt;
  if (!receipt || receipt.id !== pending.brainBatch || !/^[0-9a-f-]{36}$/.test(receipt.token)) return;
  const commit = (await git(root, ['log', '-1', '--format=%H', '--grep=^' + marker(receipt) + '$', 'HEAD'])).trim();
  if (!commit) return;
  const pushed = await gitOk(root, ['merge-base', '--is-ancestor', commit, 'origin/' + branch]);
  const prefix = receipt.pad && notes.slice(0, receipt.pad.length);
  return { ...receipt, commit, pushed, notes: prefix && digest(prefix) === receipt.pad.digest ? prefix : '' };
}
