// Lyra's queue ("Up next"). Spotify's own queue can only be added to at the end, so Lyra
// keeps the order itself and hands Spotify one song at a time, shortly before the current
// one ends. That is what makes "play next" (first place) possible. The handing runs here on
// the Pi, so the queue keeps going with the phone in the pocket or the page closed.

export function migrate(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS q_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, pos REAL NOT NULL,
    uri TEXT NOT NULL, name TEXT, artists TEXT, image TEXT, ms INTEGER, added_at INTEGER NOT NULL
  )`);
}

export const list = db => db.prepare('SELECT id, uri, name, artists, image, ms FROM q_items ORDER BY pos').all();

export function add(db, item, { first = false } = {}) {
  const edge = db.prepare(`SELECT ${first ? 'MIN' : 'MAX'}(pos) AS p FROM q_items`).get().p;
  const pos = edge == null ? 0 : first ? edge - 1 : edge + 1;
  db.prepare('INSERT INTO q_items (pos, uri, name, artists, image, ms, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(pos, String(item.uri), item.name || null, item.artists || null, item.image || null, item.ms || null, Date.now());
}
export const remove = (db, id) => db.prepare('DELETE FROM q_items WHERE id = ?').run(id);
export function toTop(db, id) {
  const min = db.prepare('SELECT MIN(pos) AS p FROM q_items').get().p ?? 0;
  db.prepare('UPDATE q_items SET pos = ? WHERE id = ?').run(min - 1, id);
}
export const clear = db => db.exec('DELETE FROM q_items');
const head = db => db.prepare('SELECT * FROM q_items ORDER BY pos LIMIT 1').get();

// Hands the first song to Spotify and drops it from Lyra's queue.
async function hand(db, api) {
  const h = head(db);
  if (!h) return null;
  await api('POST', `/me/player/queue?uri=${encodeURIComponent(h.uri)}`);
  remove(db, h.id);
  return h;
}

// "Next" with something in Lyra's queue: hand it over, then skip to it.
export async function next(db, api) {
  const h = await hand(db, api);
  await api('POST', '/me/player/next');
  return h;
}

export function loop(db, api, log = () => {}, scheduler = { later: setTimeout, cancel: clearTimeout }) {
  let timer = null, handedDuring = null;
  async function tick() {
    let wait = 30e3;
    try {
      if (head(db)) {
        const s = await api('GET', '/me/player');
        const it = s?.item;
        if (s?.is_playing && it) {
          const left = it.duration_ms - s.progress_ms;
          const key = `${it.uri}:${Math.round((Date.now() - s.progress_ms) / 10000)}`;
          if (left < 20e3 && handedDuring !== key) {
            const h = await hand(db, api);
            handedDuring = key;
            if (h) log(`queue: next up ${h.name}`);
            wait = 15e3;
          } else wait = Math.max(2e3, Math.min(15e3, left - 18e3));
        } else wait = 10e3;
      }
    } catch (e) { log(`queue: ${e.message}`); wait = 20e3; }
    timer = scheduler.later(tick, wait);
  }
  timer = scheduler.later(tick, 0);
  return { kick() { scheduler.cancel(timer); timer = scheduler.later(tick, 300); } };
}
