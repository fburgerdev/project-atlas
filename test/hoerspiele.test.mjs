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
  assert.deepEqual(lib.map(a => `${a.series}:${a.fall}:${a.id}`), ['originale:1:a1', 'originale:2:a5', 'originale:3:a4', 'neue:12:a2']);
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
test('Die drei ???: both name formats, only the main series, newest first', () => {
  const ddf = [{ name: 'Die drei ???' }];
  assert.deepEqual(hs.parseAlbum('001/und der Super-Papagei', ddf), { series: 'ddf', fall: 1, title: 'und der Super-Papagei' });
  assert.deepEqual(hs.parseAlbum('Folge 241: Meister des Lichts', ddf), { series: 'ddf', fall: 241, title: 'Meister des Lichts' });
  assert.equal(hs.parseAlbum('Folge 103: SOS im Bike-Park', [{ name: 'Die drei ??? Kids' }]), null);
  assert.equal(hs.parseAlbum('Folge 241: Meister des Lichts'), null);
  assert.equal(hs.parseAlbum('Adventskalender - O Geisterbaum', ddf), null);
});

test('Die drei ???: read by year slices, a full slice is split, a gap is searched by number', async () => {
  const db = openDb(':memory:'); hs.migrate(db);
  const ddf = [{ name: 'Die drei ???' }];
  const al = (id, name, year) => ({ id, name, artists: ddf, total_tracks: 40, release_date: `${year}-01-01` });
  const all = [al('d1', '001/und der Super-Papagei', 1979), al('d3', '003/und der Karpatenhund', 1980), al('d241', 'Folge 241: Meister des Lichts', 2026),
    { id: 'k', name: 'Folge 2: Kids', artists: [{ name: 'Die drei ??? Kids' }], total_tracks: 9, release_date: '2001-01-01' }];
  const queries = [];
  const api = async (method, path) => {
    const q = decodeURIComponent(path.split('q=')[1]);
    queries.push(q);
    const y = q.match(/year:(\d+)-(\d+)/);
    if (y) {
      const [from, to] = [Number(y[1]), Number(y[2])];
      if (to - from > 30) return { albums: { total: 150, items: [], next: 'x' } };
      return { albums: { total: 2, items: all.filter(a => { const yr = Number(a.release_date.slice(0, 4)); return yr >= from && yr <= to; }), next: null } };
    }
    if (q.includes(' 002')) return { albums: { items: [al('d2', '002/und der Phantomsee', 1979)], next: null } };
    return { albums: { items: [], next: null } };
  };
  await hs.sync(db, api, () => {}, { now: new Date('2026-12-06'), pace: 0 });
  const lib = hs.library(db).filter(a => a.series === 'ddf');
  assert.deepEqual(lib.map(a => a.fall).slice(0, 4), [241, 3, 2, 1]);
  assert.ok(queries.some(q => q.includes('year:1979-2002')), 'the full slice was split');
});

test('progress can be cleared', async () => {
  const db = openDb(':memory:'); hs.migrate(db);
  const api = fakeApi();
  await hs.sync(db, api);
  await hs.tracks(db, api, 'a1');
  hs.saveProgress(db, { albumId: 'a1', trackUri: 'spotify:track:t2', positionMs: 61000 });
  assert.equal(hs.clearProgress(db, 'a1'), true);
  assert.equal(hs.library(db).find(x => x.id === 'a1').progress, null);
  assert.equal(hs.clearProgress(db, 'a1'), false);
});
