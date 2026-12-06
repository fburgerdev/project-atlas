// All state lives in one SQLite file in the data folder (node:sqlite, no native build).
// The web server and the daily job (a separate process) share it; WAL keeps that safe.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS artists (
      id INTEGER PRIMARY KEY,           -- Deezer artist id
      name TEXT NOT NULL,
      source TEXT NOT NULL,             -- seed | library | related | claude
      prior REAL NOT NULL DEFAULT 1,    -- how promising before any feedback
      related_done INTEGER NOT NULL DEFAULT 0,
      top_done INTEGER NOT NULL DEFAULT 0,
      reason TEXT,
      added_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tracks (
      id INTEGER PRIMARY KEY,           -- Deezer track id
      artist_id INTEGER NOT NULL,
      artist_name TEXT NOT NULL,
      title TEXT NOT NULL,
      rank INTEGER NOT NULL DEFAULT 0,
      isrc TEXT,
      spotify_id TEXT,
      state TEXT NOT NULL DEFAULT 'pool',  -- pool | delivered | known | missing
      delivered_on TEXT,                -- YYYY-MM-DD of the last playlist it was in
      times_delivered INTEGER NOT NULL DEFAULT 0,
      outcome TEXT,                     -- like | played | removed | unplayed
      added_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tracks_artist ON tracks(artist_id);
    CREATE INDEX IF NOT EXISTS tracks_spotify ON tracks(spotify_id);
    -- What is already in your Spotify library: Liked Songs and your own playlists.
    CREATE TABLE IF NOT EXISTS known (key TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS library_artists (name TEXT PRIMARY KEY, songs INTEGER NOT NULL);
    -- Every play seen in "recently played" (polled hourly, since Spotify keeps only the last 50).
    CREATE TABLE IF NOT EXISTS plays (spotify_id TEXT NOT NULL, played_at TEXT NOT NULL, PRIMARY KEY (spotify_id, played_at));
    CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
  `);
  if (file !== ':memory:') {
    // The Spotify login stays out of the database, which Atlas saves to the data repo: it lives in
    // spotify.local.json beside it, which git ignores (*.local.json). A login still in the database
    // moves there once.
    const secretFile = path.join(path.dirname(file), 'spotify.local.json');
    SECRET_FILES.set(db, secretFile);
    for (const key of SECRET_KEYS) {
      const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
      if (row) { writeSecret(secretFile, key, JSON.parse(row.value)); db.prepare('DELETE FROM kv WHERE key = ?').run(key); }
    }
  }
  return db;
}

const SECRET_KEYS = new Set(['spotify_tokens', 'spotify_pkce']);
const SECRET_FILES = new WeakMap(); // db -> its spotify.local.json
const readSecrets = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
function writeSecret(f, key, value) {
  const all = readSecrets(f);
  if (value === null || value === undefined) delete all[key]; else all[key] = value;
  fs.writeFileSync(f + '.tmp', JSON.stringify(all, null, 2), { mode: 0o600 });
  fs.renameSync(f + '.tmp', f);
}

export function getKv(db, key, fallback = null) {
  const sf = SECRET_KEYS.has(key) && SECRET_FILES.get(db);
  if (sf) return readSecrets(sf)[key] ?? fallback;
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : fallback;
}

export function setKv(db, key, value) {
  const sf = SECRET_KEYS.has(key) && SECRET_FILES.get(db);
  if (sf) return writeSecret(sf, key, value);
  if (value === null || value === undefined) db.prepare('DELETE FROM kv WHERE key = ?').run(key);
  else db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

export function logRun(db, kind, summary) {
  db.prepare('INSERT INTO runs (at, kind, summary) VALUES (?, ?, ?)').run(Date.now(), kind, JSON.stringify(summary));
}

// One normalised key for "the same song", across Deezer and Spotify and across releases.
export const norm = s => String(s || '').toLowerCase()
  .replace(/\(.*?\)|\[.*?\]/g, ' ')
  .replace(/\s[-–]\s.*$/, ' ')
  .replace(/\b(feat|ft)\.?\s.*$/, ' ')
  .replace(/[^a-z0-9äöüß]+/g, ' ').trim();

export const songKey = (artist, title) => `nt:${norm(String(artist).split(/,|&| x | feat/i)[0])}|${norm(title)}`;
