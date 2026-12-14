import { createHash } from 'node:crypto';

// Identify the exact question shown to the user without keeping its contents.
export function clarificationKey({ id, question, reason, person, waitingOn, firstActionFor }) {
  return createHash('sha256').update(JSON.stringify([id, question, reason, person, waitingOn, firstActionFor])).digest('hex');
}

export const dismissalId = (threadId, key) => 'hestia:' + threadId + ':dismissed:' + key;
