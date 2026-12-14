// User deletions only. A poll removing a stale or duplicate thread must never
// suppress a future request. Keep receipts with the portable inbox data.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { clarificationKey, dismissalId } from '../../clarification-key.mjs';
import { DATA_DIR } from './config.js';
import { replaceFile } from './util.js';

const file = path.join(DATA_DIR, 'cards', 'dismissals.json');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function read() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}

function save(receipts) {
  fs.mkdirSync(path.dirname(file), { recursive:true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(receipts) + '\n');
  replaceFile(tmp, file);
}

export function dismiss(thread) {
  const { card, suggestion } = thread;
  if (card?.type === 'clarification' && !thread.withdrawn) {
    const receipts = read();
    const group = receipts[digest(['question', card.source])] ??= {};
    const key = clarificationKey(card);
    group[key] = card.answer ? true : {
      threadId:thread.id, ts:Date.now(), source:card.source, id:card.id,
    };
    save(receipts);
  } else if (thread.kind === 'suggestion' && suggestion?.ids?.length) {
    const receipts = read();
    const group = receipts[digest(['suggestion', suggestion.source, suggestion.scope])] ??= {};
    for (const id of suggestion.ids) group[digest(id)] = true;
    save(receipts);
  }
}

// Only a successful, complete snapshot for this owner and account can
// retire receipts. New evidence or an item offered again after withdrawal
// gets a fresh conversation.
function filter(scope, pending, keyOf) {
  const receipts = read();
  const group = receipts[scope];
  if (!group) return;
  const keep = {};
  for (const [id, value] of pending.entries()) {
    const key = keyOf(value);
    if (!group[key]) continue;
    keep[key] = group[key];
    pending.delete(id);
  }
  if (Object.keys(keep).length === Object.keys(group).length) return;
  if (Object.keys(keep).length) receipts[scope] = keep;
  else delete receipts[scope];
  save(receipts);
}

export const filterQuestions = (source, wanted) => filter(digest(['question', source]), wanted, clarificationKey);
export const filterSuggestions = (source, scope, ids) => filter(digest(['suggestion', source, scope]), ids, digest);
export const dismissedQuestions = () => Object.values(read()).flatMap(group =>
  Object.entries(group).filter(([, value]) => value !== true).map(([key, { threadId, ts, source, id }]) => ({
    id:dismissalId(threadId, key), threadId, ts,
    source:'hestia', kind:'clarification-dismissed', author:'user', text:'',
    clarificationSource:source, clarificationId:id,
  })));
