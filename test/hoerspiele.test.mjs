import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import * as hs from '../server/hoerspiele.js';

test('album names are read into series, case and title', () => {
  assert.deepEqual(hs.parseAlbum('Die Originale - Fall 16: Der zweite Fleck'), { series: 'originale', fall: 16, title: 'Der zweite Fleck' });
  assert.deepEqual(hs.parseAlbum('Die neuen Fälle, Fall 61: Das Haupt der Medusa'), { series: 'neue', fall: 61, title: 'Das Haupt der Medusa' });
  assert.equal(hs.parseAlbum('Eine tödliche Melodie (Die Abenteuer des jungen Sherlock Holmes, Folge 9)'), null);
});

function fakeApi() {
  const albums = [
    { id: 'a1', name: 'Die Originale - Fall 1: Das Haus bei den Blutbuchen', total_tracks: 20 },
    { id: 'a2', name: 'Die neuen Fälle, Fall 12: Der verhängnisvolle Schlüssel', total_tracks: 23 },
    { id: 'a3', name: 'Die Originale - Fall 1: Das Haus bei den Blutbuchen', total_tracks: 1 },
    { id: 'x', name: 'Sonderermittler der Krone, Folge 24', total_tracks: 10 },
    { id: 'a5', name: 'Die Originale - Fall 2: Der blaue Karfunkel', total_tracks: 18 },
    { id: 'a4', name: 'Die Originale - Fall 3: Das gefleckte Band', total_tracks: 19 },
  ];
  return async (method, path) => {
    if (path.startsWith('/search?type=album')) {
      const q = decodeURIComponent(path.split('q=')[1]);
      const offset = Number(path.match(/offset=(\d+)/)?.[1] || 0);
      if (q.includes('"Fall ')) return { albums: { items: q.includes('Fall 2"') ? [albums[4]] : [], next: null } };
      const list = q.includes('Originale') ? [albums[0], albums[2], albums[5], albums[3]] : [albums[1], albums[3]];
      return { albums: { items: offset ? [] : list, next: offset ? null : 'more' } };
    }
    if (path.startsWith('/albums/a1/tracks')) return { items: [1, 2, 3].map(n => ({ uri: `spotify:track:t${n}`, name: `Teil ${n}`, duration_ms: 180000 })), next: null };
    throw new Error('unexpected ' + path);
  };
}

test('sync keeps only the two series, fills a gap by case number, one entry per case', async () => {
  const db = openDb(':memory:'); hs.migrate(db);
  const r = await hs.sync(db, fakeApi());
  assert.equal(r.albums, 5);
  const lib = hs.library(db);
  assert.deepEqual(lib.map(a => `${a.series}:${a.fall}:${a.id}`), ['neue:12:a2', 'originale:1:a1', 'originale:2:a5', 'originale:3:a4']);
});

test('progress: where you stopped, and done near the end of the last part', async () => {
  const db = openDb(':memory:'); hs.migrate(db);
  const api = fakeApi();
  await hs.sync(db, api);
  await hs.tracks(db, api, 'a1');
  hs.saveProgress(db, { albumId: 'a1', trackUri: 'spotify:track:t2', positionMs: 61000 });
  let a = hs.library(db).find(x => x.id === 'a1');
  assert.deepEqual([a.progress.n, a.progress.positionMs, a.progress.done], [2, 61000, false]);
  hs.saveProgress(db, { albumId: 'a1', trackUri: 'spotify:track:t3', positionMs: 170000 });
  a = hs.library(db).find(x => x.id === 'a1');
  assert.equal(a.progress.done, true);
  assert.equal(hs.saveProgress(db, { albumId: 'nope', trackUri: 'x', positionMs: 1 }), false);
});