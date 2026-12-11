import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from './db.js';
import { migrate as library } from './library.js';
import { migrate as hoerspiele } from './hoerspiele.js';
import { migrate as queue } from './queue.js';

const secretKeys = ['spotify_tokens', 'spotify_pkce'];
const portableKeys = new Set(('claude_last_run hs_synced_at last_playlist last_playlist_on lib_refreshed_at mood paused plays_hour prefs spotify_client_id spotify_playlist_id spotify_playlist_url spotify_user swipes_since_claude').split(' '));
const fileName = 'music.json';
const privateFile = 'spotify.local.json';
const migrated = '.lyra-migrated';
function schema(file) {
  const db = openDb(file);
  library(db);
  hoerspiele(db);
  queue(db);
  return db;
}
function tables(db) {
  return db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(row => row.name);
}
const model = schema(':memory:');
const columns = new Map(tables(model).map(name => [name, model.prepare('PRAGMA table_info('+name+')').all().map(row => row.name)]));
model.close();

function checkDirectory(dir, legacy = false) {
  if (!fs.existsSync(dir)) return;
  if (path.relative(fs.realpathSync(dir), path.resolve(dir))) throw new Error('Linked Lyra data directory');
  for (const name of fs.readdirSync(dir)) {
    const info = fs.lstatSync(path.join(dir, name));
    const snapshot = legacy && ['music.db.snapshot', 'music.db.snapshot.tmp'].includes(name);
    if (!info.isFile() || info.nlink !== 1 || (!snapshot && !['music.db', 'music.db-shm','music.db-wal','music.db-journal',privateFile,migrated].includes(name)))
      throw new Error('Unsupported Lyra storage layout');
  }
}
function readLogin(dir) {
  const file = path.join(dir, privateFile);
  if (!fs.existsSync(file)) return {};
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== 'win32' && (stat.mode & 0o077))) throw new Error('Lyra credential file must be private');
  let login;
  try { login = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('Invalid local Spotify credentials'); }
  if (!login || typeof login !== 'object' || Array.isArray(login)) throw new Error('Invalid local Spotify credentials');
  return login;
}
export function checkLyraCredentials(dir) {
  const tokens = readLogin(dir).spotify_tokens;
  if (typeof tokens?.refresh !== 'string' || !tokens.refresh.trim()) throw new Error('Restore the Spotify login on this device before handover');
  return true;
}

// The operator's private restore (e.g. decrypted from the device vault) never
// enters a snapshot, argv, a log message, or any database page.
export function restoreLyraCredentials(dir, privateBackupDir) {
  checkDirectory(dir);
  checkLyraCredentials(privateBackupDir);
  const { spotify_tokens } = readLogin(privateBackupDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, privateFile);
  const temp = fs.mkdtempSync(path.join(path.dirname(dir), '.spotify-'));
  try {
    const file = path.join(temp, privateFile);
    fs.writeFileSync(file, JSON.stringify({ spotify_tokens }), { mode: 0o600, flush: true });
    fs.renameSync(file, target);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  return checkLyraCredentials(dir);
}

function readState(dir, localLogin) {
  checkDirectory(dir, !!localLogin);
  let file = path.join(dir, 'music.db');
  if (localLogin && !fs.existsSync(file)) file += '.snapshot';
  if (!fs.existsSync(file)) return {};
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('BEGIN');
    const existing = tables(db);
    if (!existing.includes('kv') || existing.some(name => !columns.has(name))) throw new Error('Unsupported Lyra database schema');
    const state = {};
    for (const [table, fields] of columns) {
      state[table] = [];
      if (!existing.includes(table)) continue;
      const actual = db.prepare('PRAGMA table_info('+table+')').all().map(row => row.name);
      if (JSON.stringify(fields) !== JSON.stringify(actual)) throw new Error('Unsupported Lyra table columns');
      for (const row of db.prepare('SELECT * FROM '+table+' ORDER BY rowid').iterate()) {
        if (table === 'kv' && secretKeys.includes(row.key)) {
          if (localLogin && !Object.hasOwn(localLogin, row.key)) localLogin[row.key] = JSON.parse(row.value);
          continue;
        }
        if (table === 'kv' && !portableKeys.has(row.key)) throw new Error('Unknown Lyra setting requires review');
        state[table].push(fields.map(field => row[field]));
      }
    }
    return { [fileName]: Buffer.from(JSON.stringify(state)).toString('base64') };
  } finally { db.close(); }
}
export const captureLyra = dir => readState(dir);

function decode(files) {
  if (JSON.stringify(Object.keys(files)) !== JSON.stringify([fileName])) throw new Error('Invalid Lyra snapshot files');
  const state = JSON.parse(Buffer.from(files[fileName], 'base64').toString('utf8'));
  if (Object.keys(state).length !== columns.size) throw new Error('Incomplete Lyra snapshot');
  for (const [table, fields] of columns) {
    if (!Array.isArray(state[table]) || state[table].some(row => !Array.isArray(row) || row.length !== fields.length ||
      row.some(value => value !== null && typeof value !== 'string' && !Number.isFinite(value)) ||
      (table === 'kv' && !portableKeys.has(row[0])))) throw new Error('Invalid Lyra snapshot rows');
  }
  return state;
}
export function restoreLyra(dir, files) {
  const state = decode(files);
  checkDirectory(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'music.db');
  if (fs.existsSync(file)) return replaceRows(file, state);
  // Keep the receiver's previous (empty) state visible until the initial
  // database is complete. A failed restore can therefore pass preflight again.
  const stage = fs.mkdtempSync(path.join(path.dirname(dir), '.lyra-restore-'));
  try {
    const staged = path.join(stage, 'music.db');
    replaceRows(staged, state);
    fs.renameSync(staged, file);
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

function replaceRows(file, state) {
  const db = schema(file);
  try {
    db.exec('BEGIN IMMEDIATE');
    for (const [table, fields] of columns) {
      if (table === 'sqlite_sequence') continue;
      db.exec('DELETE FROM '+table);
      const insert = db.prepare('INSERT INTO '+table+' VALUES ('+fields.map(() => '?').join(',')+')');
      for (const row of state[table]) insert.run(...row);
    }
    db.exec('DELETE FROM sqlite_sequence');
    const seq = db.prepare('INSERT INTO sqlite_sequence VALUES (?, ?)');
    for (const row of state.sqlite_sequence) seq.run(...row);
    db.exec('COMMIT');
  } finally { db.close(); }
}

// Only the initial migration copies credentials, locally, outside the transfer snapshot.
// The final directory appears in a single rename. A retry leaves an installed runtime intact.
export function migrateLyra(source, destination) {
  checkDirectory(destination);
  if (fs.existsSync(path.join(destination, migrated))) return destination;
  checkDirectory(source, true);
  const login = readLogin(source);
  const files = readState(source, login);
  const installed = captureLyra(destination);
  if (files[fileName] && installed[fileName] && files[fileName] !== installed[fileName])
    throw new Error('Legacy and runtime Lyra databases disagree');
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(parent, '.lyra-'));
  try {
    if (files[fileName]) restoreLyra(stage, files);
    if (Object.keys(login).length) fs.writeFileSync(path.join(stage, privateFile), JSON.stringify(login), { mode: 0o600, flush: true });
    if (JSON.stringify(captureLyra(stage)) !== JSON.stringify(files)) throw new Error('Lyra migration verification failed');
    fs.writeFileSync(path.join(stage, migrated), '1', { mode: 0o600, flush: true });
    if (!fs.existsSync(destination)) fs.renameSync(stage, destination);
    else {
      // A receiver may already have a privately provisioned login. Install
      // complete files individually and write the completion marker last.
      for (const name of [privateFile, 'music.db', migrated]) {
        const from = path.join(stage, name);
        const to = path.join(destination, name);
        if (fs.existsSync(from) && !fs.existsSync(to)) fs.renameSync(from, to);
      }
    }
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  return destination;
}
