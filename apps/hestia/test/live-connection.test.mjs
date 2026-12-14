import test from 'node:test';
import assert from 'node:assert/strict';
import { watchEvents } from '../public/live-connection.js';

function setup(t, refresh) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const streams = [];
  const changes = [];
  const previous = globalThis.EventSource;
  globalThis.EventSource = class {
    close() { this.closed = true; }
  };
  t.after(() => { globalThis.EventSource = previous; });
  const reconnect = watchEvents({
    listen: source => streams.push(source),
    refresh,
    ready: () => changes.push('ready'),
    lost: () => changes.push('lost'),
  });
  return { streams, changes, reconnect, tick: ms => t.mock.timers.tick(ms) };
}

test('restart recovers after a closed stream and a failed state read', async t => {
  let reads = 0;
  const { streams, changes, reconnect, tick } = setup(t, async () => {
    if (++reads === 2) throw new Error('Bad gateway');
  });
  await streams[0].onopen();
  reconnect(); // Start failed before the event stream noticed the restart
  streams[0].onerror();
  assert.ok(streams[0].closed);
  tick(1500);
  assert.equal(streams.length, 2);
  streams[1].onerror(); // relay returned 503, no native retry
  tick(3000);
  await streams[2].onopen();
  assert.ok(streams[2].closed);
  assert.deepEqual(changes, ['ready', 'lost', 'lost', 'lost']);
  tick(5000);
  await streams[3].onopen();
  tick(30_000);
  assert.equal(streams.length, 4);
  assert.equal(changes.at(-1), 'ready');
  streams[3].onerror();
  tick(1500);
  assert.equal(streams.length, 5, 'delay reset after a successful read');
});

test('a stalled state read cannot clear the offline indicator after a timeout', async t => {
  let finish, signal;
  const { streams, changes, tick } = setup(t, s => {
    signal = s;
    return new Promise(resolve => { finish = resolve; });
  });
  const opening = streams[0].onopen();
  tick(20_000);
  assert.ok(signal.aborted);
  tick(1500);
  finish();
  await opening;
  streams[0].onerror();
  assert.deepEqual(changes, ['lost']);
  assert.equal(streams.length, 2);
  assert.ok(!streams[1].closed);
});
