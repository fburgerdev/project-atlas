// Feedback. What you do with a Discovery song decides what it says about its artist:
//   saved (Liked Songs, or added to one of your own playlists)   like     +2
//   played but not saved                                          played   -0.5
//   deleted from the Discovery playlist before the next morning   removed  -1.5
//   never played                                                  unplayed  0 (may come back once)
// A song saved up to 14 days later still counts as a like.
// Swipes in the app (swipe.js) count too: right = like (+2, and saved to Liked Songs),
// left = skip (-1).
import { norm, songKey } from './db.js';

export const WEIGHTS = { like: 2, played: -0.5, removed: -1.5, unplayed: 0, skip: -1 };
const LOOKBACK_DAYS = 14;

export const keysOf = t => [
  t.id && `id:${t.id}`,
  t.isrc && `isrc:${t.isrc.toUpperCase()}`,
  ...(t.artists || [t.artist]).filter(Boolean).slice(0, 1).map(a => songKey(a, t.title)),
].filter(Boolean);

// Rebuilds what counts as "already yours" from Liked Songs and your own playlists
// (the Discovery playlist itself excluded).
export async function syncLibrary(db, sp, discoveryId) {
  const saved = await sp.savedTracks();
  const fromLists = [];
  for (const p of await sp.ownPlaylists()) {
    if (p.id === discoveryId) continue;
    try { fromLists.push(...await sp.playlistTracks(p.id)); } catch { /* a playlist that cannot be read is skipped */ }
  }
  const all = [...saved, ...fromLists];
  const counts = new Map();
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM known; DELETE FROM library_artists;');
    const ins = db.prepare('INSERT OR IGNORE INTO known (key) VALUES (?)');
    for (const t of all) {
      for (const k of keysOf(t)) ins.run(k);
      for (const a of t.artists || []) counts.set(a, (counts.get(a) || 0) + 1);
    }
    const insA = db.prepare('INSERT INTO library_artists (name, songs) VALUES (?, ?)');
    for (const [name, n] of counts) insA.run(name, n);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { saved: saved.length, fromPlaylists: fromLists.length, artists: counts.size };
}

export function isKnown(db, t) {
  const q = db.prepare('SELECT 1 FROM known WHERE key = ?');
  return keysOf(t).some(k => q.get(k));
}

export async function pollPlays(db, sp) {
  const plays = await sp.recentlyPlayed();
  const ins = db.prepare('INSERT OR IGNORE INTO plays (spotify_id, played_at) VALUES (?, ?)');
  let n = 0;
  for (const p of plays) if (p.id) n += Number(ins.run(p.id, p.playedAt).changes);
  return n;
}

const polling = new WeakMap();
export function catchUpPlays(db, sp, now = Date.now()) {
  const hour = String(Math.floor(now / 3600000));
  if (db.prepare("SELECT value FROM kv WHERE key='plays_hour'").get()?.value === hour)
    return Promise.resolve(0);
  if (!polling.has(db)) {
    polling.set(db, pollPlays(db, sp).then(count => {
      db.prepare("INSERT OR REPLACE INTO kv VALUES ('plays_hour', ?)").run(hour);
      return count;
    }).finally(() => polling.delete(db)));
  }
  return polling.get(db);
}

const daysAgo = (today, n) => new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10);

// Sets the outcome of every song delivered in the last 14 days. currentIds: the Spotify ids
// in the Discovery playlist right now, to see what was deleted from the latest batch.
export function evaluate(db, { today, currentIds }) {
  const recent = db.prepare(`SELECT * FROM tracks WHERE state = 'delivered' AND delivered_on >= ?`).all(daysAgo(today, LOOKBACK_DAYS));
  const latest = db.prepare(`SELECT MAX(delivered_on) AS d FROM tracks WHERE state = 'delivered'`).get().d;
  const played = db.prepare('SELECT 1 FROM plays WHERE spotify_id = ? AND played_at >= ? LIMIT 1');
  const set = db.prepare('UPDATE tracks SET outcome = ? WHERE id = ?');
  const current = new Set(currentIds || []);
  const tally = { like: 0, played: 0, removed: 0, unplayed: 0 };
  for (const t of recent) {
    let outcome;
    if (isKnown(db, { id: t.spotify_id, isrc: t.isrc, artist: t.artist_name, title: t.title })) outcome = 'like';
    else if (t.outcome === 'removed') outcome = 'removed';
    else if (currentIds && t.delivered_on === latest && !current.has(t.spotify_id)) outcome = 'removed';
    else if (played.get(t.spotify_id, t.delivered_on)) outcome = 'played';
    else outcome = 'unplayed';
    if (outcome !== t.outcome) set.run(outcome, t.id);
    tally[outcome]++;
  }
  return tally;
}

export function artistStats(db) {
  const rows = db.prepare(`
    SELECT a.*,
      SUM(t.outcome = 'like') AS likes, SUM(t.outcome = 'played') AS played,
      SUM(t.outcome = 'removed') AS removed, SUM(t.outcome = 'unplayed') AS unplayed,
      SUM(t.outcome = 'skip') AS skips,
      MAX(t.delivered_on) AS last_delivered
    FROM artists a LEFT JOIN tracks t ON t.artist_id = a.id AND t.state IN ('delivered', 'swiped')
    GROUP BY a.id`).all();
  return rows.map(r => {
    const likes = Number(r.likes || 0), played = Number(r.played || 0), removed = Number(r.removed || 0), skips = Number(r.skips || 0);
    const score = r.prior + WEIGHTS.like * likes + WEIGHTS.played * played + WEIGHTS.removed * removed + WEIGHTS.skip * skips;
    const blocked = score <= 0.2 || (removed + skips >= 2 && likes === 0);
    return { ...r, likes, played, removed, skips, unplayed: Number(r.unplayed || 0), score, blocked };
  });
}

export { norm };
