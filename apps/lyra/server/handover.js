import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from './db.js';
import { migrate as library } from './library.js';
import { migrate as hoerspiele } from './hoerspiele.js';
import { migrate as queue } from './queue.js';

const secretKeys = ['spotify_tokens', 'spotify_pkce'];
const portableKeys = new Set(('player_sync claude_last_run hs_synced_at last_playlist last_playlist_on lib_refreshed_at mood paused plays_hour prefs spotify_client_id spotify_playlist_id spotify_playlist_url spotify_user swipes_since_claude').split(' '));
const fileName = 'music.db';
const privateFile = 'spotify.local.json';
const migrated = '.lyra-migrated';
function stagingParent(dir) {
  const checkout = path.resolve(dir, '../..');
  return path.basename(checkout) === 'data-project-atlas' ? path.dirname(checkout) : path.dirname(dir);
}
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

function checkDirectory(dir, legacy = true) {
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
  const temp = fs.mkdtempSync(path.join(stagingParent(dir), '.spotify-'));
  try {
    const file = path.join(temp, privateFile);
    fs.writeFileSync(file, JSON.stringify({ spotify_tokens }), { mode: 0o600, flush: true });
    fs.renameSync(file, target);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  return checkLyraCredentials(dir);
}

function readState(dir, localLogin) {
  checkDirectory(dir);
  let file = path.join(dir, 'music.db');
  if (!fs.existsSync(file)) {
    if (!fs.existsSync(file+'.snapshot')) return null;
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'lyra-legacy-'));
    try {
      fs.copyFileSync(file+'.snapshot',path.join(stage,fileName));
      return readState(stage, localLogin);
    } finally { fs.rmSync(stage,{recursive:true,force:true}); }
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; BEGIN');
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger','view') OR sql LIKE 'CREATE VIRTUAL%'").get()) throw new Error('Unsupported Lyra database schema');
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
    return state;
  } finally { db.close(); }
}
function portable(state) {
  if (!state) return {};
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'lyra-clean-'));
  try {
    const file = path.join(stage, fileName);
    replaceRows(file, state);
    return { [fileName]: fs.readFileSync(file).toString('base64') };
  } finally { fs.rmSync(stage, { recursive:true, force:true }); }
}
export const captureLyra = dir => portable(readState(dir));

export function inspectLyraLibrary(dir, {checkLogin = true} = {}) {
  checkDirectory(dir);
  const credentials = checkLogin ? readLogin(dir) : undefined;
  const state = readState(dir, credentials);
  const bytes = state && Buffer.from(portable(state)[fileName], 'base64');
  const snapshot = bytes && createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  return { snapshot, login: Boolean(credentials?.spotify_tokens?.refresh?.trim?.()) };
}

// Standbys retain their old files outside the checkout. Only a local login
// is needed until a verified handover delivers the owner's database.
export function prepareLyraStandby(sources, destination, accepted, backup) {
  const dirs = [...new Set([destination, ...sources])];
  const inspected = dirs.map(dir => ({ dir, ...inspectLyraLibrary(dir) }));
  const source = inspected.find(row => row.login);
  if (!source && !backup) throw new Error('Standby requires a private Spotify login');
  if (!source) checkLyraCredentials(backup);
  const login = readLogin(source?.dir || backup);
  if (!login.spotify_tokens) readState(source.dir, login);
  if (inspected[0].snapshot && inspected[0].snapshot !== accepted) {
    const backup = fs.mkdtempSync(path.join(stagingParent(destination), '.lyra-preserved-'));
    fs.renameSync(destination, path.join(backup, 'library'));
    try { writeStandbyLogin(destination, login); }
    catch (error) {
      if (!fs.existsSync(path.join(destination, privateFile))) {
        if (fs.existsSync(destination)) fs.rmdirSync(destination);
        fs.renameSync(path.join(backup, 'library'), destination);
      }
      throw error;
    }
  } else if (!readLogin(destination).spotify_tokens) writeStandbyLogin(destination, login);
  checkLyraCredentials(destination);
}

function writeStandbyLogin(destination, login) {
  fs.mkdirSync(destination, {recursive:true, mode:0o700});
  const stage = fs.mkdtempSync(path.join(stagingParent(destination), '.lyra-login-'));
  try {
    const file = path.join(stage, privateFile);
    fs.writeFileSync(file, JSON.stringify(login), {mode:0o600, flush:true});
    fs.renameSync(file, path.join(destination, privateFile));
  } finally { fs.rmSync(stage, {recursive:true, force:true}); }
}

// SQLite records the version of the last writer at offset 96 in the file
// header. Rebuilding the same rows on another Node release can change this
// stamp. Compare every other byte, including free space and schema, against
// the clean reconstruction. Git still authenticates the exact original blob.
export function sameLyraSnapshot(clean, incoming) {
  const snapshot = files => {
    if (Object.keys(files).length !== 1 || typeof files[fileName] !== 'string') return null;
    const bytes = Buffer.from(files[fileName], 'base64');
    if (bytes.length < 100 || bytes.toString('base64') !== files[fileName]) return null;
    const writer = bytes.readUInt32BE(96);
    return writer >= 3000000 && writer < 4000000 ? bytes : null;
  };
  const a = snapshot(clean);
  const b = snapshot(incoming);
  return Boolean(a && b && a.subarray(0, 96).equals(b.subarray(0, 96)) && a.subarray(100).equals(b.subarray(100)));
}

function decode(files) {
  if (JSON.stringify(Object.keys(files)) !== JSON.stringify([fileName])) throw new Error('Invalid Lyra snapshot files');
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'lyra-incoming-'));
  let state;
  try {
    fs.writeFileSync(path.join(stage,fileName), Buffer.from(files[fileName], 'base64'), {mode:0o600});
    state = readState(stage);
    if (!sameLyraSnapshot(portable(state), files)) throw new Error('Noncanonical Lyra database');
  } finally { fs.rmSync(stage, { recursive:true, force:true }); }
  if (Object.keys(state).length !== columns.size) throw new Error('Incomplete Lyra snapshot');
  for (const [table, fields] of columns) {
    if (!Array.isArray(state[table]) || state[table].some(row => !Array.isArray(row) || row.length !== fields.length ||
      row.some(value => value !== null && typeof value !== 'string' && !Number.isFinite(value)) ||
      (table === 'kv' && !portableKeys.has(row[0])))) throw new Error('Invalid Lyra snapshot rows');
  }
  return state;
}
export function validateLyra(files) { decode(files); }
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

// The service has stopped and its verified source is still intact. Stage its
// portable rows and private login together before moving any previous runtime.
export function adoptStandaloneLyra(source, destination, expected) {
  if (path.resolve(source) === path.resolve(destination))
    throw new Error('Standalone Lyra must have a separate data directory');
  const current = inspectLyraLibrary(source);
  if (!current.login || current.snapshot !== expected) throw new Error('Standalone Lyra changed before migration');
  checkDirectory(destination);
  const parent = stagingParent(destination);
  fs.mkdirSync(path.dirname(destination), {recursive:true, mode:0o700});
  const stage = fs.mkdtempSync(path.join(parent, '.lyra-adopt-'));
  try {
    const next = path.join(stage, 'runtime');
    migrateLyra(source, next);
    const staged = inspectLyraLibrary(next);
    if (!staged.login || staged.snapshot !== expected) throw new Error('Staged standalone Lyra library or login changed');
    fs.unlinkSync(path.join(next, migrated));
    let preserved;
    if (fs.existsSync(destination)) {
      preserved = path.join(fs.mkdtempSync(path.join(parent, '.lyra-preserved-')), 'library');
      fs.renameSync(destination, preserved);
    }
    try { fs.renameSync(next, destination); }
    catch (error) {
      if (preserved && !fs.existsSync(destination)) fs.renameSync(preserved, destination);
      throw error;
    }
    if (path.basename(path.resolve(destination, '../..')) === 'data-project-atlas')
      fs.writeFileSync(path.join(parent, migrated), '1', {mode:0o600, flush:true});
  } finally { fs.rmSync(stage, {recursive:true, force:true}); }
}

// Only the initial migration copies credentials, locally, outside the transfer snapshot.
// The final directory appears in a single rename. A retry leaves an installed runtime intact.
export function migrateLyra(source, destination) {
  checkDirectory(destination);
  const checkout = path.resolve(destination, '../..');
  const receipt = path.basename(checkout) === 'data-project-atlas'
    ? path.join(path.dirname(checkout), migrated) : path.join(destination, migrated);
  if (fs.existsSync(receipt) && fs.existsSync(path.join(destination,fileName))) return destination;
  const candidates = [...new Set([destination, ...[source].flat()].map(dir => path.resolve(dir)))];
  const hasLive = candidates.some(dir => fs.existsSync(path.join(dir, fileName)));
  const login = {};
  let files = {}, selected;
  for (const dir of candidates) {
    checkDirectory(dir);
    const local = readLogin(dir);
    const found = hasLive && !fs.existsSync(path.join(dir, fileName)) ? {} : portable(readState(dir, local));
    for (const key of secretKeys) if (!Object.hasOwn(login,key) && local[key]) login[key] = local[key];
    if (!found[fileName]) continue;
    const concrete = path.join(dir, fs.existsSync(path.join(dir,fileName)) ? fileName : 'music.db.snapshot');
    if (selected && files[fileName] !== found[fileName]) throw new Error('Competing Lyra databases: '+selected+' and '+concrete);
    selected = concrete;
    files = found;
  }
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(stagingParent(destination), '.lyra-'));
  try {
    if (files[fileName]) restoreLyra(stage, files);
    if (Object.keys(login).length) fs.writeFileSync(path.join(stage, privateFile), JSON.stringify(login), { mode: 0o600, flush: true });
    if (JSON.stringify(captureLyra(stage)) !== JSON.stringify(files)) throw new Error('Lyra migration verification failed');
    if (!fs.existsSync(destination)) fs.renameSync(stage, destination);
    else {
      // A receiver may already have a privately provisioned login. Install
      // complete files individually and write the completion marker last.
      for (const name of [privateFile, 'music.db']) {
        const from = path.join(stage, name);
        const to = path.join(destination, name);
        if (fs.existsSync(from) && (name === privateFile || !fs.existsSync(to))) fs.renameSync(from, to);
      }
    }
    if (files[fileName]) {
      const live = new DatabaseSync(path.join(destination, fileName));
      try {
        live.exec("PRAGMA secure_delete=ON; DELETE FROM kv WHERE key IN ('spotify_tokens','spotify_pkce'); VACUUM");
        if (live.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy) throw new Error('Lyra migration requires a drained runtime');
      } finally { live.close(); }
    }
    fs.writeFileSync(receipt, '1', { mode: 0o600, flush: true });
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  return destination;
}
