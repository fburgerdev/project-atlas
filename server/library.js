// The library cache: Liked Songs, the Discovery playlist and your own playlists, with their
// tracks, kept on the Pi so the page can show and start them at once, without waiting for
// Spotify. A refresh runs in the background (on start, every 30 minutes, after a swipe or
// the morning playlist, and when the page asks); it only re-reads a list whose Spotify
// snapshot changed, and never holds up what is already stored.
import { getKv, setKv } from './db.js';

export function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lib_lists (
      id TEXT PRIMARY KEY,            -- 'liked', or a Spotify playlist id
      kind TEXT NOT NULL,             -- liked | discovery | playlist
      name TEXT NOT NULL,
      image TEXT,
      total INTEGER NOT NULL DEFAULT 0,
      snapshot TEXT,
      sort INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS lib_tracks (
      list_id TEXT NOT NULL, pos INTEGER NOT NULL,
      uri TEXT NOT NULL, name TEXT NOT NULL, artists TEXT, album TEXT, image TEXT, ms INTEGER,
      PRIMARY KEY (list_id, pos)
    );
  `);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const itemTrack = it => it?.item || it?.track || null;

async function allItems(api, first, max = 1500) {
  const out = [];
  let next = first;
  while (next && out.length < max) {
    const p = await api('GET', next);
    out.push(...(p.items || []));
    next = p.next;
    if (next) await sleep(200);
  }
  return out;
}

function saveTracks(db, listId, items) {
  const tracks = items.map(itemTrack).filter(t => t && t.uri && t.type !== 'episode');
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM lib_tracks WHERE list_id = ?').run(listId);
    const ins = db.prepare('INSERT INTO lib_tracks (list_id, pos, uri, name, artists, album, image, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    tracks.forEach((t, i) => ins.run(listId, i, t.uri, t.name, (t.artists || []).map(a => a.name).join(', '),
      t.album?.name || null, t.album?.images?.at(-1)?.url || t.album?.images?.[0]?.url || null, t.duration_ms || null));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return tracks.length;
}

function saveEpisodes(db, listId, eps, show) {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM lib_tracks WHERE list_id = ?').run(listId);
    const ins = db.prepare('INSERT INTO lib_tracks (list_id, pos, uri, name, artists, album, image, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    eps.filter(e => e && e.uri).forEach((e, i) => ins.run(listId, i, e.uri, e.name, e.release_date || '', show.name,
      e.images?.at(-1)?.url || show.images?.at(-1)?.url || null, e.duration_ms || null));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function upsertList(db, l) {
  db.prepare(`INSERT INTO lib_lists (id, kind, name, image, total, snapshot, sort, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, name = excluded.name, image = excluded.image, total = excluded.total,
      snapshot = excluded.snapshot, sort = excluded.sort, updated_at = excluded.updated_at`)
    .run(l.id, l.kind, l.name, l.image || null, l.total || 0, l.snapshot || null, l.sort || 0, Date.now());
}

let running = null;
export function refresh(db, api, { log = () => {}, only = null } = {}) {
  running ||= (async () => {
    const changed = [];
    const known = id => db.prepare('SELECT snapshot, total FROM lib_lists WHERE id = ?').get(id);

    // Liked Songs: re-read when the count or the newest song changed.
    if (!only || only === 'liked') {
      const first = await api('GET', '/me/tracks?limit=1');
      const newest = itemTrack(first.items?.[0])?.uri || '';
      const snap = `${first.total}:${newest}`;
      const k = known('liked');
      if (!k || k.snapshot !== snap) {
        const items = await allItems(api, '/me/tracks?limit=50', 3000);
        saveTracks(db, 'liked', items);
        changed.push('liked');
      }
      upsertList(db, { id: 'liked', kind: 'liked', name: 'Liked Songs', total: first.total, snapshot: snap, sort: 0 });
    }

    // Playlists: yours (and Discovery among them), by snapshot id.
    if (!only || only === 'playlists') {
      const user = getKv(db, 'spotify_user');
      const discoveryId = getKv(db, 'spotify_playlist_id');
      const lists = (await allItems(api, '/me/playlists?limit=50', 300)).filter(p => p && (!user || p.owner?.id === user.id));
      const seen = new Set(['liked']);
      let sort = 2;
      for (const p of lists) {
        seen.add(p.id);
        const kind = p.id === discoveryId ? 'discovery' : 'playlist';
        const k = known(p.id);
        const total = p.items?.total ?? p.tracks?.total ?? 0;
        if (!k || k.snapshot !== p.snapshot_id) {
          await sleep(200);
          const items = await allItems(api, `/playlists/${p.id}/items?limit=50`, 1500);
          saveTracks(db, p.id, items);
          changed.push(p.name);
        }
        upsertList(db, { id: p.id, kind, name: p.name, image: p.images?.[0]?.url, total, snapshot: p.snapshot_id, sort: kind === 'discovery' ? 1 : sort++ });
      }
      for (const r of db.prepare("SELECT id FROM lib_lists WHERE kind != 'show'").all()) {
        if (!seen.has(r.id)) { db.prepare('DELETE FROM lib_lists WHERE id = ?').run(r.id); db.prepare('DELETE FROM lib_tracks WHERE list_id = ?').run(r.id); }
      }
    }

    // Podcasts: your saved shows with their newest 50 episodes.
    if (!only || only === 'shows') {
      try {
        const shows = (await allItems(api, '/me/shows?limit=50', 200)).map(s => s.show).filter(Boolean);
        const keep = new Set();
        for (const sh of shows) {
          const id = `show:${sh.id}`;
          keep.add(id);
          const snap = String(sh.total_episodes ?? '');
          const k = known(id);
          if (!k || k.snapshot !== snap) {
            await sleep(200);
            const eps = (await api('GET', `/shows/${sh.id}/episodes?limit=50&market=DE`)).items || [];
            saveEpisodes(db, id, eps, sh);
            changed.push(sh.name);
          }
          upsertList(db, { id, kind: 'show', name: sh.name, image: sh.images?.[0]?.url, total: sh.total_episodes || 0, snapshot: snap, sort: 100 });
        }
        for (const r of db.prepare("SELECT id FROM lib_lists WHERE kind = 'show'").all()) {
          if (!keep.has(r.id)) { db.prepare('DELETE FROM lib_lists WHERE id = ?').run(r.id); db.prepare('DELETE FROM lib_tracks WHERE list_id = ?').run(r.id); }
        }
      } catch (e) { log(`library: podcasts: ${e.message}`); }
    }    setKv(db, 'lib_refreshed_at', Date.now());
    if (changed.length) log(`library: updated ${changed.join(', ')}`);
    return { changed };
  })().finally(() => { running = null; });
  return running;
}
export const isRefreshing = () => Boolean(running);

export function lists(db) {
  return db.prepare('SELECT id, kind, name, image, total, updated_at FROM lib_lists ORDER BY sort, name').all();
}

export function tracks(db, listId) {
  return db.prepare('SELECT pos, uri, name, artists, album, image, ms FROM lib_tracks WHERE list_id = ? ORDER BY pos').all(listId);
}

// A heart in the player: Liked Songs change here at once, with the snapshot Spotify will
// report afterwards, so the next refresh does not read the whole list again.
export function setLiked(db, uri, liked, meta = {}) {
  const l = db.prepare("SELECT total FROM lib_lists WHERE id = 'liked'").get();
  if (!l) return;
  const has = db.prepare("SELECT 1 FROM lib_tracks WHERE list_id = 'liked' AND uri = ?").get(uri);
  db.exec('BEGIN');
  try {
    let total = l.total;
    if (liked && !has) {
      db.prepare("UPDATE lib_tracks SET pos = -(pos + 1) WHERE list_id = 'liked'").run();
      db.prepare("UPDATE lib_tracks SET pos = -pos WHERE list_id = 'liked'").run();
      db.prepare("INSERT INTO lib_tracks (list_id, pos, uri, name, artists, album, image, ms) VALUES ('liked', 0, ?, ?, ?, ?, ?, ?)")
        .run(uri, String(meta.name || ''), meta.artists || null, meta.album || null, meta.image || null, Number(meta.ms) || null);
      total++;
    }
    if (!liked && has) { db.prepare("DELETE FROM lib_tracks WHERE list_id = 'liked' AND uri = ?").run(uri); total = Math.max(0, total - 1); }
    const newest = db.prepare("SELECT uri FROM lib_tracks WHERE list_id = 'liked' ORDER BY pos LIMIT 1").get()?.uri || '';
    db.prepare("UPDATE lib_lists SET total = ?, snapshot = ?, updated_at = ? WHERE id = 'liked'").run(total, `${total}:${newest}`, Date.now());
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// A version stamp for the whole library, so the page re-downloads only when something changed.
export function version(db) {
  const r = db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS u, GROUP_CONCAT(snapshot) AS s FROM lib_lists').get();
  const hs = db.prepare('SELECT COUNT(*) AS n FROM hs_albums').get().n;
  const prog = db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS u FROM hs_progress').get();
  const parts = db.prepare('SELECT COUNT(*) AS n FROM hs_tracks').get().n;
  let h = 0;
  for (const c of `${r.n}|${r.s}|${hs}|${prog.n}:${prog.u || 0}|${parts}`) h = (h * 31 + c.charCodeAt(0)) | 0;
  return String(h >>> 0);
}