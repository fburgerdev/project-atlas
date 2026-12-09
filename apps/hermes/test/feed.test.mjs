import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore, acknowledge, markHanded } from '../lib/sync.mjs';
import { openChats, addMessage } from '../lib/chats.mjs';

function directory(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hermes-feed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('independent readers replay committed changes, including removals and late mail, after restart', t => {
  const dir = directory(t);
  t.mock.method(Date, 'now', () => 1000);
  writeFileSync(path.join(dir, 'items.json'), JSON.stringify({ items: {
    a: { id: 'a', threadId: 'thread', date: 1, category: 'reply', state: 'new' },
  } }));
  const store = openStore(dir);
  const initial = store.changesSince(0);
  assert.equal(initial.changes[0].item.conversationId, 'thread');
  markHanded(store, 'a', { thread: 'h1' });
  assert.deepEqual(store.changesSince(initial.fetchedAt).changes, []);
  acknowledge(store, ['a']);
  delete store.data.items.a;
  store.data.items.b = { id: 'b', threadId: 'thread', date: 2, state: 'new' };
  store.save();
  const catchup = store.changesSince(initial.fetchedAt);
  assert.deepEqual(catchup.changes.map(c => [c.type, c.item?.id || c.id]), [
    ['updated', 'a'], ['added', 'b'], ['removed', 'a'],
  ]);
  assert.equal(catchup.changes[0].item.state, 'acknowledged');
  const restarted = openStore(dir);
  assert.deepEqual(restarted.changesSince(initial.fetchedAt), catchup);
  assert.deepEqual(restarted.changesSince(0).changes[0], initial.changes[0]);
  assert.deepEqual(restarted.changesSince(catchup.fetchedAt).changes, []);
});

test('WhatsApp updates keep their individual message IDs and previous burst versions', t => {
  const dir = directory(t), store = openStore(dir), chats = openChats(dir);
  const record = { chat: 'test-chat', from: 'sender', date: 100, text: 'first' };
  addMessage(store, chats, { ...record, id: '1' });
  addMessage(store, chats, { ...record, id: '2', text: 'second' });
  assert.deepEqual(store.changesSince(0).changes.map(c => [c.item.conversationId, c.item.messageIds]), [
    ['test-chat', ['1']], ['test-chat', ['1', '2']],
  ]);
});

test('full journal segments remain replayable after the inbox is cleared', t => {
  const dir = directory(t), store = openStore(dir);
  for (let n = 0; n < 300; n++) store.data.items[n] = { id: String(n), threadId: 'thread' };
  store.save();
  const first = store.changesSince(0);
  store.data.items = {};
  store.save();
  const reader = openStore(dir);
  assert.equal(reader.changesSince(0).changes.length, 600);
  assert.equal(reader.changesSince(first.fetchedAt).changes.filter(c => c.type === 'removed').length, 300);
});

test('reverse paging matches visible published history across concurrent rollover and restart', t => {
  const dir = directory(t), store = openStore(dir);
  const visible = c => (c.item || c).account === 'allowed';
  for (let n = 0; n < 160; n++) store.data.items[n] = {
    id: String(n), provider: 'gmail', account: n % 3 ? 'allowed' : 'hidden',
  };
  store.save();
  store.data.items[1].state = 'acknowledged';
  delete store.data.items[2];
  store.save();
  const expected = store.changesSince(0).changes.filter(visible).reverse();
  const first = store.changelog(null, visible);
  assert.ok(first.nextBefore);
  store.data.items = {};
  store.save();
  const reader = openStore(dir);
  const seen = [...first.changes];
  let cursor = first.nextBefore;
  while (cursor) {
    const page = reader.changelog(cursor, visible);
    seen.push(...page.changes);
    cursor = page.nextBefore;
  }
  assert.deepEqual(seen, expected);
  assert.throws(() => reader.changelog('invalid', visible), { status: 400 });
  rmSync(path.join(dir, 'inbox-feed', reader.data.feed.segments[0] + '.json'));
  assert.throws(() => reader.changelog(null, visible), { status: 503, message: 'Changelog segment unavailable' });
});
