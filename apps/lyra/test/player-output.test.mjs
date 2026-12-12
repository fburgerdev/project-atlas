import test from 'node:test';
import assert from 'node:assert/strict';
import { playbackHost } from '../server/pi.js';

test('music, Hörspiele and sheet selectors follow a playing track and a paused case across outputs', async t => {
  const panel = () => ({ classList: { toggle() {}, remove() {}, add() {} }, setAttribute() {} });
  const selectors = [panel(), panel(), panel()];
  const toast = panel();
  const storage = new Map();
  globalThis.localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  globalThis.document = {
    querySelectorAll: selector => selector === '[data-out]' ? selectors : [],
    getElementById: () => toast,
    createElement: () => ({}),
    head: { appendChild: () => window.onSpotifyWebPlaybackSDKReady() },
  };
  globalThis.window = { Spotify: { Player: class {
    addListener(event, callback) { if (event === 'ready') this.ready = callback; }
    connect() { this.ready({device_id:'browser'}); }
  } } };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let device = { id:'browser', name:'Lyra' };
  let host = playbackHost('hub', {});
  let playing = true, available = true;
  const transfers = [];
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    const json = data => Response.json(data);
    if (url === '/api/status') return json({ playbackHost:host });
    if (url === '/api/spotify/token') return json({ token:'fixture', expires:Date.now()+1000000 });
    if (url === '/api/host/speaker') {
      assert.deepEqual(JSON.parse(opts.body), {id:host.id, receiver:host.receiver});
      return json({ host });
    }
    const path = new URL(url).pathname;
    if (path.endsWith('/devices')) return json({devices:available ? [{id:'receiver', name:host.receiver}, {id:'browser', name:'Lyra'}] : []});
    assert.ok(path.endsWith('/me/player'));
    if (opts.method === 'GET') return json({device, item:{type:playing ? 'track' : 'episode'}, progress_ms:42000, is_playing:playing});
    const body = JSON.parse(opts.body);
    transfers.push(body);
    device = {id:body.device_ids[0], name:body.device_ids[0] === 'browser' ? 'Lyra' : host.receiver};
    return new Response(null, {status:204});
  });
  const player = await import('../public/player.js');
  const checkLabels = label => selectors.forEach(el => assert.ok(el.innerHTML.includes('<span>' + label + '</span>')));
  await player.toggleOut();
  checkLabels('Hub');
  assert.equal(player.current().progress_ms, 42000);
  playing = false;
  await player.toggleOut();
  checkLabels('This device');
  host = playbackHost('Studio', {});
  available = false;
  await player.toggleOut();
  checkLabels('This device');
  assert.match(toast.textContent, /Studio/);
  available = true;
  await player.toggleOut();
  checkLabels('Studio');
  assert.equal(player.current().progress_ms, 42000);
  assert.deepEqual(transfers, [
    {device_ids:['receiver'], play:true}, {device_ids:['browser'], play:false}, {device_ids:['receiver'], play:false},
  ]);
});
