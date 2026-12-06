import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, setKv } from '../server/db.js';
import * as lib from '../server/library.js';
import * as hs from '../server/hoerspiele.js';

const tr = (id, name) => ({ uri: `spotify:track:${id}`, name, type: 'track', artists: [{ name: 'A' }], album: { name: 'Al', images: [{ url: 'img' }] }, duration_ms: 1000 });

function fakeApi(state) {
  state.calls = [];
  return async (method, path) => {
    state.calls.push(path);
    if (path.startsWith('/me/tracks?limit=1')) return { total: state.liked.length, items: [{ track: state.liked[0] }] };
    if (path.startsWith('/me/tracks')) return { items: state.liked.map(t => ({ track: t })), next: null };
    if (path.startsWith('/me/playlists')) return { items: state.playlists.map(p => ({ id: p.id, name: p.name, owner: { id: 'me' }, snapshot_id: p.snap, items: { total: p.tracks.length }, images: [] })), next: null };
    const m = path.match(/^\/playlists\/(\w+)\/items/);
    if (m) return { items: state.playlists.find(p => p.id === m[1]).tracks.map(t => ({ item: t })), next: null };
    throw new Error('unexpected ' + path);
  };
}

test('library: lists and tracks are stored; unchanged lists are not read again', async () => {
  const db = openDb(':memory:'); lib.migrate(db); hs.migrate(db);
  setKv(db, 'spotify_user', { id: 'me' }); setKv(db, 'spotify_playlist_id', 'disc');
  const state = { liked: [tr('a', 'One'), tr('b', 'Two')], playlists: [{ id: 'disc', name: 'Discovery', snap: 's1', tracks: [tr('c', 'Three')] }, { id: 'p2', name: 'Mine', snap: 'x1', tracks: [tr('d', 'Four')] }] };
  const api = fakeApi(state);
  await lib.refresh(db, api);
  assert.deepEqual(lib.lists(db).map(l => [l.id, l.kind, l.total]), [['liked', 'liked', 2], ['disc', 'discovery', 1], ['p2', 'playlist', 1]]);
  assert.deepEqual(lib.tracks(db, 'liked').map(t => t.name), ['One', 'Two']);
  const v1 = lib.version(db);

  state.calls.length = 0;
  await lib.refresh(db, api);
  assert.ok(!state.calls.some(c => c.startsWith('/playlists/')), 'no playlist re-read when the snapshot is the same');
  assert.ok(!state.calls.some(c => c.startsWith('/me/tracks?limit=50')), 'no Liked Songs re-read when nothing changed');
  assert.equal(lib.version(db), v1);

  state.liked.unshift(tr('z', 'New'));
  state.calls.length = 0;
  state.playlists[0] = { ...state.playlists[0], snap: 's2', tracks: [tr('y', 'Fresh')] };
  state.playlists.pop();
  await lib.refresh(db, api);
  assert.deepEqual(lib.tracks(db, 'liked').map(t => t.name), ['New', 'One', 'Two']);
  assert.deepEqual(lib.tracks(db, 'disc').map(t => t.name), ['Fresh']);
  assert.ok(!lib.lists(db).some(l => l.id === 'p2'), 'a deleted playlist leaves the library');
  assert.notEqual(lib.version(db), v1);
});
test('a heart changes Liked Songs at once, with the snapshot Spotify will report', async () => {
  const db = openDb(':memory:'); lib.migrate(db); hs.migrate(db);
  setKv(db, 'spotify_user', { id: 'me' });
  const state = { liked: [tr('a', 'One'), tr('b', 'Two')], playlists: [] };
  const api = fakeApi(state);
  await lib.refresh(db, api);
  const v1 = lib.version(db);
  lib.setLiked(db, 'spotify:track:z', true, { name: 'New', artists: 'B' });
  assert.deepEqual(lib.tracks(db, 'liked').map(t => t.name), ['New', 'One', 'Two']);
  assert.notEqual(lib.version(db), v1);
  // Spotify now reports the same: the refresh does not read the whole list again.
  state.liked.unshift(tr('z', 'New'));
  state.calls.length = 0;
  await lib.refresh(db, api, { only: 'liked' });
  assert.deepEqual(state.calls, ['/me/tracks?limit=1']);
  lib.setLiked(db, 'spotify:track:a', false);
  assert.deepEqual(lib.tracks(db, 'liked').map(t => t.name), ['New', 'Two']);
  assert.equal(lib.lists(db).find(l => l.id === 'liked').total, 2);
});
