import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, getKv, setKv } from '../server/db.js';

test('the Spotify login lives beside the database, not in it, and moves out once', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lyra-'));
  const file = path.join(dir, 'music.db');
  const first = openDb(file);
  first.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run('spotify_tokens', JSON.stringify({ refresh: 'r1' }));
  first.close();
  const db = openDb(file);
  assert.deepEqual(getKv(db, 'spotify_tokens'), { refresh: 'r1' });
  assert.equal(db.prepare("SELECT count(*) AS n FROM kv WHERE key = 'spotify_tokens'").get().n, 0);
  setKv(db, 'spotify_tokens', { refresh: 'r2' });
  setKv(db, 'spotify_playlist_id', 'p');
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'spotify.local.json'), 'utf8')).spotify_tokens.refresh, 'r2');
  assert.equal(getKv(db, 'spotify_playlist_id'), 'p');
  setKv(db, 'spotify_tokens', null);
  assert.equal(getKv(db, 'spotify_tokens'), null);
  db.close();
  const raw = new DatabaseSync(file);
  assert.equal(raw.prepare("SELECT count(*) AS n FROM kv WHERE key LIKE 'spotify_tok%'").get().n, 0);
  raw.close();
  assert.ok(existsSync(path.join(dir, 'spotify.local.json')));
});
