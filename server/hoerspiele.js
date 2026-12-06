// Hörspiele: series of audio dramas on Spotify, kept as a local library on the Pi so that
// search and lists are instant. Playback itself is Spotify's (Connect devices, or the page
// as its own player via the Web Playback SDK); this module holds the catalogue and where
// you left off in each episode.
//
// A series is a name and an artist on Spotify plus a pattern for the album names. The sync
// (weekly, and on first use) finds them by search; see sync() below.
import { getKv, setKv } from './db.js';

export const SERIES = [
  { key: 'originale', name: 'Die Originale', artist: 'Sherlock Holmes', match: /^Die Originale\s*[-–,:]\s*Fall\s*(\d+)\s*[:\-–]\s*(.+)$/i },
  { key: 'neue', name: 'Die neuen Fälle', artist: 'Sherlock Holmes', match: /^Die neuen F(?:ä|a)lle\s*[-–,:]\s*Fall\s*(\d+)\s*[:\-–]\s*(.+)$/i },
];

export function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS hs_albums (
      id TEXT PRIMARY KEY,            -- Spotify album id
      series TEXT NOT NULL,
      fall INTEGER NOT NULL,
      title TEXT NOT NULL,
      name TEXT NOT NULL,
      image TEXT,
      tracks INTEGER,
      released TEXT
    );
    CREATE TABLE IF NOT EXISTS hs_tracks (
      album_id TEXT NOT NULL, n INTEGER NOT NULL, uri TEXT NOT NULL, name TEXT NOT NULL, ms INTEGER NOT NULL,
      PRIMARY KEY (album_id, n)
    );
    CREATE TABLE IF NOT EXISTS hs_progress (
      album_id TEXT PRIMARY KEY, track_uri TEXT NOT NULL, n INTEGER, position_ms INTEGER NOT NULL,
      done INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
    );
  `);
}

export function parseAlbum(name) {
  for (const s of SERIES) {
    const m = String(name).trim().match(s.match);
    if (m) return { series: s.key, fall: Number(m[1]), title: m[2].trim() };
  }
  return null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function pages(api, first, max = 400) {
  const out = [];
  let next = first, n = 0;
  while (next && n++ < max) {
    const p = await api('GET', next);
    out.push(...(p.items || []).filter(Boolean));
    next = p.next;
    if (next) await sleep(300);
  }
  return out;
}

// Search per series (album:"Die Originale" artist:"Sherlock Holmes"), 10 per page, then one
// search per case number still missing. About 25 requests, paced so Spotify does not
// rate-limit (reading the artist's 1,800 releases one by one did).
let syncing = null;
export function sync(db, api, log = () => {}) {
  syncing ||= (async () => {
    const t0 = Date.now();
    const ins = db.prepare(`INSERT INTO hs_albums (id, series, fall, title, name, image, tracks, released) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET series = excluded.series, fall = excluded.fall, title = excluded.title, name = excluded.name,
        image = excluded.image, tracks = excluded.tracks, released = excluded.released`);
    const keep = (a, series) => {
      const p = a && parseAlbum(a.name);
      if (!p || p.series !== series) return false;
      ins.run(a.id, p.series, p.fall, p.title, a.name, a.images?.[0]?.url || null, a.total_tracks || null, a.release_date || null);
      return true;
    };
    const search = q => api('GET', `/search?type=album&limit=10&market=DE&q=${encodeURIComponent(q)}`);
    let kept = 0;
    for (const s of SERIES) {
      const q = `album:"${s.name}" artist:"${s.artist}"`;
      for (let offset = 0; offset < 1000; offset += 10) {
        const r = await api('GET', `/search?type=album&limit=10&offset=${offset}&market=DE&q=${encodeURIComponent(q)}`);
        const items = (r.albums?.items || []).filter(Boolean);
        const hits = items.filter(a => keep(a, s.key)).length;
        kept += hits;
        if (!items.length || !r.albums?.next || hits === 0) break;
        await sleep(300);
      }
      const have = new Set(db.prepare('SELECT fall FROM hs_albums WHERE series = ?').all(s.key).map(r => r.fall));
      const max = Math.max(0, ...have);
      for (let n = 1; n <= max; n++) {
        if (have.has(n)) continue;
        await sleep(300);
        const r = await search(`"${s.name}" "Fall ${n}" artist:"${s.artist}"`);
        for (const a of (r.albums?.items || []).filter(Boolean)) {
          const p = parseAlbum(a.name);
          if (p?.series === s.key && p.fall === n && keep(a, s.key)) { kept++; break; }
        }
      }
    }
    setKv(db, 'hs_synced_at', Date.now());
    log(`hoerspiele: ${kept} albums in ${Math.round((Date.now() - t0) / 1000)}s`);
    return { albums: kept };
  })().finally(() => { syncing = null; });
  return syncing;
}
export const isSyncing = () => Boolean(syncing);
export const needsSync = (db, now = Date.now()) => now - getKv(db, 'hs_synced_at', 0) > 7 * 864e5;

export function library(db) {
  const rows = db.prepare(`SELECT a.*, p.track_uri, p.n AS p_n, p.position_ms, p.done, p.updated_at
    FROM hs_albums a LEFT JOIN hs_progress p ON p.album_id = a.id`).all();
  // The same case can exist as several releases (box sets, re-issues): keep the one with the most tracks.
  const best = new Map();
  for (const r of rows) {
    const k = `${r.series}:${r.fall}`;
    const b = best.get(k);
    if (!b || (r.updated_at && !b.updated_at) || (!b.updated_at && (r.tracks || 0) > (b.tracks || 0))) best.set(k, r);
  }
  return [...best.values()].sort((a, b) => a.series.localeCompare(b.series) || a.fall - b.fall).map(r => ({
    id: r.id, uri: `spotify:album:${r.id}`, series: r.series, fall: r.fall, title: r.title, image: r.image, tracks: r.tracks,
    progress: r.track_uri ? { trackUri: r.track_uri, n: r.p_n, positionMs: r.position_ms, done: Boolean(r.done), at: r.updated_at } : null,
  }));
}

export async function tracks(db, api, albumId) {
  let rows = db.prepare('SELECT n, uri, name, ms FROM hs_tracks WHERE album_id = ? ORDER BY n').all(albumId);
  if (rows.length) return rows;
  const items = await pages(api, `/albums/${albumId}/tracks?limit=50&market=DE`, 20);
  const ins = db.prepare('INSERT OR REPLACE INTO hs_tracks (album_id, n, uri, name, ms) VALUES (?, ?, ?, ?, ?)');
  items.forEach((t, i) => ins.run(albumId, i + 1, t.uri, t.name, t.duration_ms));
  return db.prepare('SELECT n, uri, name, ms FROM hs_tracks WHERE album_id = ? ORDER BY n').all(albumId);
}

// Where you are in an episode. "done" once the last track is nearly over.
export function saveProgress(db, { albumId, trackUri, positionMs }) {
  if (!db.prepare('SELECT 1 FROM hs_albums WHERE id = ?').get(albumId)) return false;
  const t = db.prepare('SELECT n, ms FROM hs_tracks WHERE album_id = ? AND uri = ?').get(albumId, trackUri);
  const last = db.prepare('SELECT MAX(n) AS n FROM hs_tracks WHERE album_id = ?').get(albumId).n;
  const done = t && last && t.n === last && positionMs > t.ms - 20000 ? 1 : 0;
  db.prepare(`INSERT INTO hs_progress (album_id, track_uri, n, position_ms, done, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(album_id) DO UPDATE SET track_uri = excluded.track_uri, n = excluded.n, position_ms = excluded.position_ms,
      done = excluded.done, updated_at = excluded.updated_at`)
    .run(albumId, trackUri, t?.n ?? null, Math.max(0, Math.round(positionMs)), done, Date.now());
  return true;
}

// Reads the part lists of every case once, in the background, so a case opens and starts
// without asking Spotify first.
export async function prefetchTracks(db, api, log = () => {}) {
  const missing = db.prepare('SELECT a.id FROM hs_albums a WHERE NOT EXISTS (SELECT 1 FROM hs_tracks t WHERE t.album_id = a.id)').all();
  for (const { id } of missing) {
    try { await tracks(db, api, id); } catch (e) { log(`hoerspiele tracks ${id}: ${e.message}`); if (e.status === 429) break; }
    await sleep(400);
  }
  return missing.length;
}

export function allTracks(db) {
  const out = {};
  for (const t of db.prepare('SELECT album_id, n, uri, name, ms FROM hs_tracks ORDER BY album_id, n').all()) (out[t.album_id] ||= []).push([t.n, t.uri, t.ms]);
  return out;
}