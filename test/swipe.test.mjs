import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { addSeeds } from '../server/picker.js';
import { refillDeck, deck, swipe, undo } from '../server/swipe.js';
import { artistStats, isKnown } from '../server/learn.js';
import { runDaily } from '../server/daily.js';

function fakeDeezer() {
  const name = i => `Artist ${i}`;
  return {
    async findArtist(n) { const i = Number(String(n).replace(/\D/g, '')) || 0; return { id: 1000 + i, name: name(i) }; },
    async related(id) { const i = id - 1000; return [1, 2, 3, 4].map(k => ({ id: 1000 + ((i + k) % 40), name: name((i + k) % 40) })); },
    async topTracks(id) {
      const i = id - 1000;
      return Array.from({ length: 15 }, (_, k) => ({ id: id * 100 + k, title: `Song ${i}.${k}`, artistId: id, artistName: name(i), rank: 1000 - k, readable: true }));
    },
    async getTrack(id) { return { id, isrc: `ISRC${id}`, preview: `https://preview/${id}.mp3`, readable: true, cover: 'c' }; },
    async chart() { return []; },
  };
}

function fakeSpotify() {
  const state = { saved: [], playlist: [] };
  const byIsrc = isrc => { const id = Number(isrc.replace('ISRC', '')); const a = Math.floor(id / 100) - 1000; return { id: `sp${id}`, uri: `spotify:track:sp${id}`, title: `Song ${a}.${id % 100}`, artists: [`Artist ${a}`], isrc }; };
  return {
    state,
    async findTrack({ isrc }) { return byIsrc(isrc); },
    async save(uris) { state.saved.push(...uris); },
    async unsave(uris) { state.saved = state.saved.filter(u => !uris.includes(u)); },
    async savedTracks() { return state.saved.map(u => byIsrc('ISRC' + u.split(':sp')[1])); },
    async ownPlaylists() { return []; },
    async playlistTracks() { return state.playlist; },
    async recentlyPlayed() { return []; },
    async discoveryPlaylist() { return 'disc'; },
    async replacePlaylist(id, uris) { state.playlist = uris.map(u => byIsrc('ISRC' + u.split(':sp')[1])); },
  };
}

async function setup() {
  const db = openDb(':memory:');
  const deezer = fakeDeezer();
  await addSeeds(db, deezer, ['Artist 1', 'Artist 2', 'Artist 3']);
  return { db, deezer, sp: fakeSpotify() };
}

test('the deck holds songs from different artists, with previews', async () => {
  const { db, deezer } = await setup();
  await refillDeck(db, deezer);
  const cards = await deck(db, deezer, 5);
  assert.equal(cards.length, 5);
  assert.equal(new Set(cards.map(c => c.artist)).size, 5);
  assert.ok(cards.every(c => c.preview));
});

test('right saves to Liked Songs and is never shown again; left lowers the artist', async () => {
  const { db, deezer, sp } = await setup();
  await refillDeck(db, deezer);
  const [a, b] = await deck(db, deezer, 2);
  const before = Object.fromEntries(artistStats(db).map(s => [s.name, s.score]));

  const r = await swipe(db, { deezer, sp, id: a.id, direction: 'right' });
  assert.equal(r.saved, true);
  assert.deepEqual(sp.state.saved, [`spotify:track:sp${a.id}`]);
  assert.ok(isKnown(db, { isrc: `ISRC${a.id}` }));
  await swipe(db, { deezer, sp, id: b.id, direction: 'left' });

  const after = Object.fromEntries(artistStats(db).map(s => [s.name, s.score]));
  assert.equal(after[a.artist], before[a.artist] + 2);
  assert.equal(after[b.artist], before[b.artist] - 1);

  for (let i = 0; i < 5; i++) {
    const next = await deck(db, deezer, 3);
    assert.ok(!next.some(c => c.id === a.id || c.id === b.id));
    for (const c of next) await swipe(db, { deezer, sp, id: c.id, direction: 'left' });
  }
});

test('two left swipes with no like and the artist is out', async () => {
  const { db, deezer, sp } = await setup();
  const id = 1005;
  db.prepare("INSERT INTO artists (id, name, source, prior, top_done, related_done, added_at) VALUES (?, 'Artist 5', 'related', 1, 1, 1, 0)").run(id);
  db.prepare("INSERT INTO tracks (id, artist_id, artist_name, title, state, added_at) VALUES (1, ?, 'Artist 5', 'x', 'queued', 0), (2, ?, 'Artist 5', 'y', 'queued', 1)").run(id, id);
  await swipe(db, { deezer, sp, id: 1, direction: 'left' });
  await swipe(db, { deezer, sp, id: 2, direction: 'left' });
  assert.ok(artistStats(db).find(a => a.id === id).blocked);
});

test('undo takes a right swipe back out of Liked Songs and puts the song on top', async () => {
  const { db, deezer, sp } = await setup();
  await refillDeck(db, deezer);
  const [a] = await deck(db, deezer, 1);
  await swipe(db, { deezer, sp, id: a.id, direction: 'right' });
  const r = await undo(db, { sp });
  assert.equal(r.undone.id, a.id);
  assert.deepEqual(sp.state.saved, []);
  const [top] = await deck(db, deezer, 1);
  assert.equal(top.id, a.id);
});

test('a song liked by swipe never lands in the Discovery playlist', async () => {
  const { db, deezer, sp } = await setup();
  await refillDeck(db, deezer, { target: 10 });
  const cards = await deck(db, deezer, 5);
  for (const c of cards) await swipe(db, { deezer, sp, id: c.id, direction: 'right' });
  await runDaily(db, { deezer, sp, today: '2026-12-06', useClaude: false });
  const ids = new Set(sp.state.playlist.map(t => t.id));
  assert.ok(cards.every(c => !ids.has(`sp${c.id}`)));
});
