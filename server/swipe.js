// The swipe deck. Same candidates and scores as the daily playlist (picker.js, learn.js),
// but one song at a time and without touching Spotify until you swipe right:
//   right = like: saved to your Liked Songs, its artist +2
//   left  = skip: its artist -1 (two skips with no like and the artist is out)
// Each swipe changes the scores at once, so the next refill already follows it.
// Songs in your library are never shown; swiped songs never come back, here or in Discovery.
import { getKv, setKv, songKey } from './db.js';
import { artistStats, isKnown, keysOf } from './learn.js';
import { addTracks, grow, familiarNames, weightedPick, lower, KNOWN_ARTIST_SHARE } from './picker.js';

const DECK_TARGET = 8;
const RECENT_ARTISTS = 12;   // an artist shows up at most once in this many swipes
const EXPLORE_SHARE = 0.3;   // share of cards from artists with no feedback yet

const queued = db => db.prepare("SELECT * FROM tracks WHERE state = 'queued' ORDER BY added_at").all();

export async function refillDeck(db, deezer, { rand = Math.random, log = () => {}, target = DECK_TARGET } = {}) {
  let need = target - queued(db).length;
  if (need <= 0) return 0;
  await grow(db, deezer, log);

  const familiar = familiarNames(db);
  const isFamiliar = a => familiar.has(lower(a.name));
  const stats = artistStats(db).filter(a => !a.blocked);
  const recent = db.prepare("SELECT artist_id FROM tracks WHERE state = 'swiped' ORDER BY added_at DESC LIMIT ?").all(RECENT_ARTISTS).map(r => r.artist_id);
  const used = new Set([...queued(db).map(t => t.artist_id), ...recent]);
  const nextTrack = db.prepare("SELECT * FROM tracks WHERE artist_id = ? AND state = 'pool' ORDER BY rank DESC LIMIT 10");
  const enqueue = db.prepare("UPDATE tracks SET state = 'queued', added_at = ? WHERE id = ?");

  let added = 0;
  for (let guard = 0; need > 0 && guard < target * 6; guard++) {
    const familiarTurn = rand() < KNOWN_ARTIST_SHARE;
    const open = stats.filter(a => !used.has(a.id) && isFamiliar(a) === familiarTurn);
    const fresh = open.filter(a => a.likes + a.skips + a.played + a.removed === 0);
    const rated = open.filter(a => a.likes + a.skips + a.played + a.removed > 0);
    const from = fresh.length && (rand() < EXPLORE_SHARE || !rated.length) ? fresh : rated.length ? rated : open;
    const artist = weightedPick(from, a => a.score, rand);
    if (!artist) { if (familiarTurn) continue; break; }
    used.add(artist.id);
    if (!artist.top_done) {
      try { addTracks(db, await deezer.topTracks(artist.id)); } catch (e) { log(`top of ${artist.name}: ${e.message}`); }
      db.prepare('UPDATE artists SET top_done = 1 WHERE id = ?').run(artist.id);
    }
    const cands = nextTrack.all(artist.id);
    for (const t of isFamiliar(artist) ? cands.slice(3) : cands) {
      if (isKnown(db, { artist: t.artist_name, title: t.title })) { db.prepare("UPDATE tracks SET state = 'known' WHERE id = ?").run(t.id); continue; }
      enqueue.run(Date.now() + added, t.id);
      added++; need--;
      break;
    }
  }
  return added;
}

// The next n cards, each with a fresh preview check (Deezer links expire) and a last
// library check by ISRC.
export async function deck(db, deezer, n = 3, log = () => {}) {
  const out = [];
  for (let round = 0; out.length < n && round < 3; round++) {
    for (const t of queued(db)) {
      if (out.length >= n) break;
      if (out.some(c => c.id === t.id)) continue;
      try {
        const fresh = await deezer.getTrack(t.id);
        db.prepare('UPDATE tracks SET isrc = COALESCE(?, isrc) WHERE id = ?').run(fresh.isrc, t.id);
        if (!fresh.preview || !fresh.readable) { db.prepare("UPDATE tracks SET state = 'missing' WHERE id = ?").run(t.id); continue; }
        if (isKnown(db, { isrc: fresh.isrc, artist: t.artist_name, title: t.title })) { db.prepare("UPDATE tracks SET state = 'known' WHERE id = ?").run(t.id); continue; }
        const artist = db.prepare('SELECT source, reason FROM artists WHERE id = ?').get(t.artist_id) || {};
        out.push({
          id: t.id, title: t.title, artist: t.artist_name, album: fresh.album, cover: fresh.cover, preview: fresh.preview,
          why: artist.source === 'seed' ? 'one of your artists' : artist.source === 'library' ? 'in your library' : artist.reason,
          source: artist.source,
        });
      } catch (e) { log(`card ${t.id}: ${e.message}`); }
    }
    if (out.length < n) await refillDeck(db, deezer, { log });
  }
  return out;
}

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });

// Records a swipe. A right swipe also saves the song to Liked Songs (sp.save); if Spotify
// fails, the like still counts and the error is shown on the page.
export async function swipe(db, { deezer, sp, id, direction, log = () => {} }) {
  const t = db.prepare("SELECT * FROM tracks WHERE id = ? AND state = 'queued'").get(id);
  if (!t) return { error: 'not in the deck' };
  const outcome = direction === 'right' ? 'like' : 'skip';
  db.prepare("UPDATE tracks SET state = 'swiped', outcome = ?, delivered_on = ?, added_at = ? WHERE id = ?").run(outcome, today(), Date.now(), id);
  setKv(db, 'swipes_since_claude', getKv(db, 'swipes_since_claude', 0) + 1);
  if (outcome === 'skip') return { ok: true };

  try {
    const isrc = t.isrc || (await deezer.getTrack(id)).isrc;
    const s = await sp.findTrack({ isrc, title: t.title, artist: t.artist_name });
    if (!s) return { ok: true, saved: false, note: 'not on Spotify' };
    await sp.save([s.uri]);
    db.prepare('UPDATE tracks SET spotify_id = ?, isrc = COALESCE(?, isrc) WHERE id = ?').run(s.id, isrc, id);
    const ins = db.prepare('INSERT OR IGNORE INTO known (key) VALUES (?)');
    for (const k of keysOf(s)) ins.run(k);
    ins.run(songKey(t.artist_name, t.title));
    return { ok: true, saved: true };
  } catch (e) {
    log(`save ${t.title}: ${e.message}`);
    return { ok: true, saved: false, note: e.message };
  }
}

// Takes back the last swipe: the song goes back on top of the deck, and a right swipe's
// save is taken out of Liked Songs again.
export async function undo(db, { sp, log = () => {} }) {
  const t = db.prepare("SELECT * FROM tracks WHERE state = 'swiped' ORDER BY added_at DESC LIMIT 1").get();
  if (!t) return { undone: null };
  if (t.outcome === 'like' && t.spotify_id) {
    try { await sp.unsave([`spotify:track:${t.spotify_id}`]); } catch (e) { log(`unsave: ${e.message}`); }
    const del = db.prepare('DELETE FROM known WHERE key = ?');
    for (const k of keysOf({ id: t.spotify_id, isrc: t.isrc, artist: t.artist_name, title: t.title })) del.run(k);
  }
  const first = db.prepare("SELECT MIN(added_at) AS m FROM tracks WHERE state = 'queued'").get().m ?? Date.now();
  db.prepare("UPDATE tracks SET state = 'queued', outcome = NULL, delivered_on = NULL, added_at = ? WHERE id = ?").run(first - 1, t.id);
  setKv(db, 'swipes_since_claude', Math.max(0, getKv(db, 'swipes_since_claude', 0) - 1));
  return { undone: { id: t.id, title: t.title } };
}
