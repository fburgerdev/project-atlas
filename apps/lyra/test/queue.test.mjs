import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import * as queue from '../server/queue.js';

const item = n => ({ uri: `spotify:track:${n}`, name: n });

test('queue: add to the end, put first, move to top, remove', () => {
  const db = openDb(':memory:'); queue.migrate(db);
  queue.add(db, item('a')); queue.add(db, item('b')); queue.add(db, item('c'), { first: true });
  assert.deepEqual(queue.list(db).map(q => q.name), ['c', 'a', 'b']);
  queue.toTop(db, queue.list(db).find(q => q.name === 'b').id);
  assert.deepEqual(queue.list(db).map(q => q.name), ['b', 'c', 'a']);
  queue.remove(db, queue.list(db)[1].id);
  assert.deepEqual(queue.list(db).map(q => q.name), ['b', 'a']);
});

test('queue: "next" hands the first song to Spotify, then skips to it', async () => {
  const db = openDb(':memory:'); queue.migrate(db);
  queue.add(db, item('a')); queue.add(db, item('b'));
  const calls = [];
  const h = await queue.next(db, async (m, p) => { calls.push(`${m} ${p}`); return null; });
  assert.equal(h.name, 'a');
  assert.deepEqual(calls, ['POST /me/player/queue?uri=spotify%3Atrack%3Aa', 'POST /me/player/next']);
  assert.deepEqual(queue.list(db).map(q => q.name), ['b']);
});

test('queue: the loop hands over only near the end of the current song, once', async () => {
  const db = openDb(':memory:'); queue.migrate(db);
  queue.add(db, item('a')); queue.add(db, item('b'));
  let progress = 100000;
  const calls = [];
  const api = async (m, p) => {
    if (p === '/me/player') return { is_playing: true, progress_ms: progress, item: { uri: 'spotify:track:now', duration_ms: 180000 } };
    calls.push(p); return null;
  };
  const realSet = global.setTimeout;
  const timers = [];
  global.setTimeout = (fn, ms) => { timers.push(fn); return timers.length; };
  try {
    queue.loop(db, api);
    await new Promise(r => setImmediate(r));
    assert.equal(calls.length, 0, 'not yet: 80 s left');
    progress = 170000;
    await timers.at(-1)(); await new Promise(r => setImmediate(r));
    assert.deepEqual(calls, ['/me/player/queue?uri=spotify%3Atrack%3Aa']);
    await timers.at(-1)(); await new Promise(r => setImmediate(r));
    assert.equal(calls.length, 1, 'still the same song: no second hand-over');
    assert.deepEqual(queue.list(db).map(q => q.name), ['b']);
  } finally { global.setTimeout = realSet; }
});