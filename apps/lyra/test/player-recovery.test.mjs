import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';

test('phone playback survives network changes and recovers only a lost local session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000000 });
  const events = {}, sdk = {}, storage = new Map(), transfers = [];
  let connects = 0, disconnects = 0, listed = true;
  const phone = id => ({ id, name: 'Lyra' });
  let device = phone('phone1'), playing = true;
  globalThis.localStorage = { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v) };
  const element = {
    addEventListener() {}, querySelector: () => element, style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => true },
  };
  globalThis.document = {
    body: element, getElementById: () => element, querySelectorAll: () => [],
    addEventListener(event, fn) { events[event] = fn; },
    createElement: () => ({}), head: { appendChild: () => window.onSpotifyWebPlaybackSDKReady() },
  };
  globalThis.window = {
    addEventListener(event, fn) { events[event] = fn; },
    Spotify: { Player: class {
      addListener(event, fn) { sdk[event] = fn; }
      connect() { sdk.ready({device_id: 'phone' + ++connects}); }
      disconnect() { disconnects++; }
    } },
  };
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    if (url === '/api/status') return Response.json({spotify:{connected:true}});
    if (url === '/api/spotify/token') return Response.json({token:'fake', expires:2000000});
    if (url === '/api/queue') return Response.json({items:[]});
    if (url.endsWith('/devices')) return Response.json({ devices: listed ? [phone('phone' + connects)] : [] });
    if (opts.method === 'GET') return device ? Response.json({device, is_playing:playing}) : new Response(null,{status:204});
    transfers.push(JSON.parse(opts.body));
    return new Response(null,{status:204});
  });
  const player = await import('../public/player.js');
  await player.init();
  await flush();
  await events.online();
  await flush();
  assert.equal(disconnects, 0);
  device = null;
  await player.poll();
  await flush();
  assert.equal(disconnects, 0, 'transient empty response with a registered phone');

  listed = false;
  await player.poll();
  await flush();
  assert.equal(disconnects, 1);
  t.mock.timers.tick(300);
  await flush();
  assert.deepEqual(transfers, [{device_ids:['phone2'], play:true}]);

  device = phone('phone2');
  await player.poll();
  t.mock.timers.tick(16000);
  await flush();
  sdk.not_ready({device_id:'phone1'});
  await flush();
  assert.equal(disconnects, 1, 'ignore stale SDK event');
  sdk.not_ready({device_id:'phone2'});
  await flush();
  assert.equal(disconnects, 2);
  device = { id:'hub', name:'Hub' };
  t.mock.timers.tick(300);
  await flush();
  assert.equal(transfers.length, 1, 'leave hub playback alone');

  device = phone('phone3');
  await player.poll();
  playing = false;
  await player.poll();
  t.mock.timers.tick(16000);
  await flush();
  device = null;
  sdk.not_ready({device_id:'phone3'});
  await events.online();
  await flush();
  assert.equal(disconnects, 2, 'respect a pause from Spotify');

  sdk.ready({device_id:'returned'});
  device = phone('returned');
  playing = true;
  await player.poll();
  device = null;
  sdk.not_ready({device_id:'returned'});
  await events.online();
  await flush();
  t.mock.timers.tick(300);
  await flush();
  assert.equal(disconnects, 3, 'one reconnect for concurrent drop and online signals');
  assert.deepEqual(transfers.slice(1), [{device_ids:['phone4'], play:true}]);
});
