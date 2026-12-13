import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore, handoffList, markHanded } from '../lib/sync.mjs';

test('the hand-off lists mail that needs an answer until Hestia takes it, oldest first', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hermes-handoff-'));
  const store = openStore(dir);
  store.data.items = {
    b: { id: 'b', threadId: 'tb', subject: 'Later', date: 2, replyNeeded: true, replyContext: 'professional', state: 'new', summary: 's' },
    a: { id: 'a', threadId: 'ta', subject: 'Earlier', date: 1, replyNeeded: true, replyContext: 'professional', state: 'read-elsewhere' },
    legacy: { id: 'legacy', threadId: 'td', date: 4, replyNeeded: true, state: 'new' },
    c: { id: 'c', threadId: 'tc', subject: 'Newsletter', date: 3, replyNeeded: false, state: 'new' },
  };
  assert.deepEqual(handoffList(store).map((i) => i.id), ['a', 'b']);
  assert.ok(handoffList(store).every(i => i.replyContext === 'professional'));
  assert.equal(markHanded(store, 'a', { thread: 'h1' }, 100), true);
  assert.equal(markHanded(store, 'zz'), false);
  assert.deepEqual(handoffList(store).map((i) => i.id), ['b']);
  assert.equal(openStore(dir).data.items.a.hestiaThread, 'h1', 'kept on disk');
  markHanded(store, 'a', { thread: 'h2' }, 200);
  assert.equal(store.data.items.a.handedAt, 100, 'taken once');
});
