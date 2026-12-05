import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, setKv, songKey } from '../server/db.js';
import { addSeeds } from '../server/picker.js';
import { runDaily } from '../server/daily.js';
import { artistStats } from '../server/learn.js';

// A small fake world: 40 artists, each related to the next few, 15 songs each.
function fakeDeezer() {
  const name = i => `Artist ${i}`;
  return {
    async findArtist(n) { const i = Number(String(n).replace(/\D/g, '')) || 0; return { id: 1000 + i, name: name(i) }; },
    async related(id) { const i = id - 1000; return [1, 2, 3, 4].map(k => ({ id: 1000 + ((i + k) % 40), name: name((i + k) % 40) })); },
    async topTracks(id) {
      const i = id - 1000;
      return Array.from({ length: 15 }, (_, k) => ({ id: id * 100 + k, title: `Song ${i}.${k}`, artistId: id, artistName: name(i), rank: 1000 - k, readable: true }));
    },
    async getTrack(id) { return { id, isrc: `ISRC${id}`, preview: 'x', readable: true }; },
    async chart() { return []; },
  };
}

function fakeSpotify({ saved = [] } = {}) {
  const state = { playlist: [], saved: [...saved], plays: [], replaced: 0 };
  const byIsrc = isrc => { const id = Number(isrc.replace('ISRC', '')); const a = Math.floor(id / 100) - 1000; return { id: `sp${id}`, uri: `spotify:track:sp${id}`, title: `Song ${a}.${id % 100}`, artists: [`Artist ${a}`], isrc }; };
  return {
    state,
    async savedTracks() { return state.saved; },
    async ownPlaylists() { return [{ id: 'disc' }]; },
    async playlistTracks(id) { return id === 'disc' ? state.playlist : []; },
    async recentlyPlayed() { return state.plays; },
    async findTrack({ isrc }) { return byIsrc(isrc); },
    async discoveryPlaylist() { return 'disc'; },
    async replacePlaylist(id, uris) { state.replaced++; state.playlist = uris.map(u => byIsrc('ISRC' + u.split(':sp')[1])); },
  };
}

async function setup(opts) {
  const db = openDb(':memory:');
  const deezer = fakeDeezer();
  await addSeeds(db, deezer, ['Artist 1', 'Artist 2', 'Artist 3']);
  return { db, deezer, sp: fakeSpotify(opts) };
}

test('makes a playlist of 30 songs, none of them already saved', async () => {
  const saved = [{ id: 'sp100100', title: 'Song 1.0', artists: ['Artist 1'], isrc: 'ISRC100100' }];
  const { db, deezer, sp } = await setup({ saved });
  const r = await runDaily(db, { deezer, sp, today: '2026-12-05', useClaude: false });
  assert.equal(r.songs, 30);
  assert.equal(sp.state.playlist.length, 30);
  assert.ok(!sp.state.playlist.some(t => t.id === 'sp100100'), 'a saved song must not come back');
  assert.equal(new Set(sp.state.playlist.map(t => t.id)).size, 30, 'no duplicates');
  const artists = sp.state.playlist.map(t => t.artists[0]);
  assert.equal(new Set(artists).size, 30, 'one song per artist');
  const familiar = artists.filter(a => ['Artist 1', 'Artist 2', 'Artist 3'].includes(a)).length;
  assert.ok(familiar <= 6, `at most a fifth from known artists, got ${familiar}`);
});

test('runs once a day unless forced', async () => {
  const { db, deezer, sp } = await setup();
  await runDaily(db, { deezer, sp, today: '2026-12-05', useClaude: false });
  const again = await runDaily(db, { deezer, sp, today: '2026-12-05', useClaude: false });
  assert.match(again.skipped, /already/);
  await runDaily(db, { deezer, sp, today: '2026-12-05', useClaude: false, force: true });
  assert.equal(sp.state.replaced, 2);
});

test('next morning: saved songs count as likes, deleted ones as removed, played ones as played', async () => {
  const { db, deezer, sp } = await setup();
  await runDaily(db, { deezer, sp, today: '2026-12-05', useClaude: false });
  const [a, b, c] = sp.state.playlist;
  sp.state.saved.push(a);                                              // saved
  sp.state.playlist = sp.state.playlist.filter(t => t.id !== b.id);    // deleted
  sp.state.plays.push({ id: c.id, playedAt: '2026-12-05T18:00:00Z' }); // played, not saved
  const r = await runDaily(db, { deezer, sp, today: '2026-12-06', useClaude: false });
  assert.deepEqual({ like: r.feedback.like, removed: r.feedback.removed, played: r.feedback.played }, { like: 1, removed: 1, played: 1 });
  assert.ok(!sp.state.playlist.some(t => t.id === a.id), 'the saved song is not delivered again');

  const stats = Object.fromEntries(artistStats(db).map(s => [s.name, s]));
  assert.ok(stats[a.artists[0]].score > stats[b.artists[0]].score, 'the saved artist ranks above the deleted one');
});

test('Claude suggestions join the candidates', async () => {
  const { db, deezer, sp } = await setup();
  const client = { beta: { messages: { create: async req => {
    assert.equal(req.model, 'claude-opus-5-5');
    assert.match(req.messages[0].content, /Artist 1/);
    return { stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: 'text', text: JSON.stringify({ artists: [{ name: 'Artist 33', reason: 'same mood' }] }) }] };
  } } } };
  const r = await runDaily(db, { deezer, sp, today: '2026-12-05', claudeClient: client });
  assert.deepEqual(r.claude, ['Artist 33']);
  const a = db.prepare("SELECT * FROM artists WHERE name = 'Artist 33'").get();
  assert.equal(a.source, 'claude');
});

test('paused: no new playlist, until resumed; forced still works', async () => {
  const { db, deezer, sp } = await setup();
  setKv(db, 'paused', true);
  const r = await runDaily(db, { deezer, sp, today: '2026-12-05', useClaude: false });
  assert.equal(r.skipped, 'paused');
  assert.equal(sp.state.replaced, 0);
  await runDaily(db, { deezer, sp, today: '2026-12-05', useClaude: false, force: true });
  assert.equal(sp.state.replaced, 1);
  setKv(db, 'paused', null);
  const again = await runDaily(db, { deezer, sp, today: '2026-12-09', useClaude: false });
  assert.equal(again.songs, 30);
});

test('song keys match across releases and features', () => {
  assert.equal(songKey('Paula Hartmann', 'Truman Show Boot (Remastered)'), songKey('Paula Hartmann', 'Truman Show Boot'));
  assert.equal(songKey('BERQ, Casper', 'Kater - Live'), songKey('BERQ', 'Kater'));
});
