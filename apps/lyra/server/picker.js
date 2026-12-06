// Chooses the songs for a playlist. Candidates come from artists: your seed artists, the
// artists most present in your library, their related artists on Deezer, and Claude's
// suggestions. Each artist has a score (prior + feedback, see learn.js); artists are drawn
// by score, one song each per playlist. About a fifth of the songs come from artists you
// already listen to (songs of theirs you don't have yet), the rest from artists new to you.
// Every song is checked against your library before it goes in.
import { artistStats, isKnown } from './learn.js';

export const PLAYLIST_SIZE = 30;
export const KNOWN_ARTIST_SHARE = 0.2;
const LIBRARY_ROOTS = 15;      // most-saved library artists used as roots for related artists
const EXPANSIONS_PER_RUN = 10; // related-artist lookups per run, normally
const MAX_EXPANSIONS = 60;     // ... and at most, when candidates run short
const MIN_NEW_ARTISTS = 90;    // new-to-you artists to keep in reach (3 playlists' worth)

export function addArtist(db, artist, source, prior, reason = null) {
  if (!artist?.id) return false;
  const r = db.prepare('INSERT OR IGNORE INTO artists (id, name, source, prior, reason, added_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(artist.id, artist.name, source, prior, reason, Date.now());
  return Number(r.changes) > 0;
}

export function addTracks(db, tracks) {
  const ins = db.prepare('INSERT OR IGNORE INTO tracks (id, artist_id, artist_name, title, rank, added_at) VALUES (?, ?, ?, ?, ?, ?)');
  let n = 0;
  for (const t of tracks) if (t.readable !== false && t.artistId) n += Number(ins.run(t.id, t.artistId, t.artistName, t.title, t.rank || 0, Date.now()).changes);
  return n;
}

export async function addSeeds(db, deezer, names, source = 'seed', prior = 3) {
  const added = [];
  for (const name of names) {
    const a = await deezer.findArtist(name).catch(() => null);
    if (a && addArtist(db, a, source, prior)) added.push(a.name);
  }
  return added;
}

export const lower = s => String(s).toLowerCase();

// Artists you already listen to: seeds plus everyone in your library.
export function familiarNames(db) {
  const names = new Set(db.prepare('SELECT name FROM library_artists').all().map(r => lower(r.name)));
  for (const r of db.prepare("SELECT name FROM artists WHERE source IN ('seed', 'library')").all()) names.add(lower(r.name));
  return names;
}

export async function grow(db, deezer, log = () => {}) {
  // Library artists become roots once (looked up on Deezer by name).
  const roots = db.prepare('SELECT name FROM library_artists ORDER BY songs DESC LIMIT ?').all(LIBRARY_ROOTS).map(r => r.name);
  const have = new Set(db.prepare('SELECT name FROM artists').all().map(r => lower(r.name)));
  await addSeeds(db, deezer, roots.filter(n => !have.has(lower(n))), 'library', 2);

  const familiar = familiarNames(db);
  // Seeds, library artists and liked artists are expanded first; others (second hop) only
  // while there are too few candidates for a playlist.
  const rootFirst = a => (a.likes > 0 || a.source === 'seed' || a.source === 'library' ? 1000 : 0) + a.score;
  const fresh = () => artistStats(db).filter(a => !a.blocked);
  let expanded = 0;
  for (;;) {
    const stats = fresh();
    const enough = stats.filter(a => familiar.has(lower(a.name)) === false).length >= MIN_NEW_ARTISTS;
    const a = stats.filter(x => !x.related_done && (rootFirst(x) >= 1000 || !enough)).sort((x, y) => rootFirst(y) - rootFirst(x))[0];
    if (!a || expanded >= MAX_EXPANSIONS || (expanded >= EXPANSIONS_PER_RUN && enough)) break;
    expanded++;
    try {
      const related = await deezer.related(a.id);
      const prior = Math.min(3, 1 + 0.4 * a.likes + (a.source === 'seed' ? 0.5 : 0));
      for (const r of related.slice(0, 12)) {
        const source = familiar.has(lower(r.name)) ? 'library' : 'related';
        addArtist(db, r, source, source === 'library' ? 2 : prior, `related to ${a.name}`);
      }
    } catch (e) { log(`related of ${a.name}: ${e.message}`); }
    db.prepare('UPDATE artists SET related_done = 1 WHERE id = ?').run(a.id);
  }
}

export function weightedPick(items, weightOf, rand) {
  const total = items.reduce((s, i) => s + Math.max(0, weightOf(i)), 0);
  if (total <= 0) return null;
  let x = rand() * total;
  for (const i of items) { x -= Math.max(0, weightOf(i)); if (x <= 0) return i; }
  return items[items.length - 1];
}

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

export async function pick(db, { deezer, sp, today, size = PLAYLIST_SIZE, rand = Math.random, log = () => {} }) {
  const familiar = familiarNames(db);
  const stats = artistStats(db).filter(a => !a.blocked)
    // an artist with no like rests two days after it was in the playlist
    .filter(a => a.likes > 0 || !a.last_delivered || daysBetween(a.last_delivered, today) >= 2);
  const isFamiliar = a => familiar.has(lower(a.name));
  let familiarLeft = Math.round(size * KNOWN_ARTIST_SHARE);
  const used = new Set();
  const picked = [];
  const candidate = db.prepare(`SELECT * FROM tracks WHERE artist_id = ? AND (
      state = 'pool'
      OR (state = 'delivered' AND outcome = 'unplayed' AND times_delivered < 2 AND delivered_on <= ?)
    ) ORDER BY state = 'pool' DESC, rank DESC LIMIT 10`);
  const mark = db.prepare('UPDATE tracks SET state = ?, isrc = COALESCE(?, isrc), spotify_id = COALESCE(?, spotify_id) WHERE id = ?');
  const weekAgo = new Date(Date.parse(today) - 7 * 864e5).toISOString().slice(0, 10);

  for (let guard = 0; picked.length < size && guard < size * 6; guard++) {
    const wantFamiliar = familiarLeft > 0 && rand() < 0.35;
    const pool = stats.filter(a => !used.has(a.id) && isFamiliar(a) === wantFamiliar);
    const fallback = stats.filter(a => !used.has(a.id) && (!isFamiliar(a) || familiarLeft > 0));
    const artist = weightedPick(pool.length ? pool : fallback, a => a.score, rand);
    if (!artist) break;
    used.add(artist.id);

    if (!artist.top_done) {
      try { addTracks(db, await deezer.topTracks(artist.id)); } catch (e) { log(`top of ${artist.name}: ${e.message}`); }
      db.prepare('UPDATE artists SET top_done = 1 WHERE id = ?').run(artist.id);
    }
    // For an artist you already listen to, skip their three biggest hits: you know those.
    const cands = candidate.all(artist.id, weekAgo);
    for (const t of isFamiliar(artist) ? cands.slice(3) : cands) {
      if (picked.some(p => p.spotifyId && p.title.toLowerCase() === t.title.toLowerCase())) continue;
      if (isKnown(db, { artist: t.artist_name, title: t.title })) { mark.run('known', null, null, t.id); continue; }
      let sTrack = null, isrc = t.isrc;
      try {
        if (!isrc) isrc = (await deezer.getTrack(t.id)).isrc;
        sTrack = await sp.findTrack({ isrc, title: t.title, artist: t.artist_name });
      } catch (e) { log(`find ${t.artist_name} – ${t.title}: ${e.message}`); if (e.status === 401 || e.status === 403) throw e; continue; }
      if (!sTrack) { mark.run('missing', isrc, null, t.id); continue; }
      if (isKnown(db, sTrack) || picked.some(p => p.spotifyId === sTrack.id)) { mark.run('known', isrc, sTrack.id, t.id); continue; }
      mark.run(t.state, isrc, sTrack.id, t.id);
      picked.push({ id: t.id, title: t.title, artist: t.artist_name, spotifyId: sTrack.id, uri: sTrack.uri, familiar: isFamiliar(artist), source: artist.source, reason: artist.reason });
      if (isFamiliar(artist)) familiarLeft--;
      break;
    }
  }
  // Mix them, but open with a strong new-artist song.
  const shuffled = picked.sort(() => rand() - 0.5);
  const first = shuffled.findIndex(p => !p.familiar);
  if (first > 0) shuffled.unshift(...shuffled.splice(first, 1));
  return shuffled;
}

export function markDelivered(db, picked, today) {
  const up = db.prepare("UPDATE tracks SET state = 'delivered', delivered_on = ?, times_delivered = times_delivered + 1, outcome = NULL WHERE id = ?");
  for (const p of picked) up.run(today, p.id);
}
