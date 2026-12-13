import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fork } from 'node:child_process';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { captureLyra, migrateLyra, restoreLyra, restoreLyraCredentials, checkLyraCredentials } from '../server/handover.js';
import { checkLaunch } from '../server/launch.js';
import { openDb, setKv, logRun } from '../server/db.js';
import { catchUpPlays } from '../server/learn.js';
import { lifecycle } from '../server/lifecycle.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lyra-peer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
test('capture reads committed WAL ratings, plays and history while excluding current and deleted tokens', async t => {
  const root = fixture(t);
  const source = path.join(root, 'old');
  const destination = path.join(root, 'runtime');
  const file = path.join(source, 'music.db');
  const writer = openDb(file);
  try {
    writer.exec("PRAGMA wal_autocheckpoint=0; PRAGMA secure_delete=OFF;");
    writer.exec("INSERT INTO tracks (id, artist_id, artist_name, title, outcome, added_at) VALUES (9,7,'X','Y','like',10)");
    logRun(writer, 'daily', { today: '2026-12-11' });
    writer.exec("INSERT INTO plays VALUES ('t','2026-12-11'); INSERT INTO kv VALUES ('spotify_tokens','{\"refresh\":\"old-private-token\"}')");
    setKv(writer, 'spotify_tokens', { refresh: 'live-private-token' });
    writer.exec("INSERT INTO kv VALUES ('spotify_pkce','{\"verifier\":\"deleted-private-token\"}'); DELETE FROM kv WHERE key='spotify_pkce'");
    writer.exec("BEGIN; UPDATE tracks SET outcome='skip'");
    assert.ok(fs.statSync(file+'-wal').size);
    const snapshot = captureLyra(source);
    const bytes = Buffer.from(snapshot['music.db'], 'base64');
    const body = bytes.toString();
    const captured = path.join(root,'published.db');
    fs.writeFileSync(captured,bytes);
    const published = new DatabaseSync(captured,{readOnly:true});
    try { assert.equal(published.prepare('SELECT outcome FROM tracks').get().outcome,'like'); }
    finally { published.close(); }
    assert.doesNotMatch(body, /private-token|spotify_tokens|spotify_pkce/);
    writer.exec('ROLLBACK');
    writer.exec("VACUUM INTO '"+(file+'.snapshot').replaceAll("'", "''")+"'");
    migrateLyra(source, destination);
    assert.deepEqual(captureLyra(destination), snapshot);
    assert.equal(checkLyraCredentials(destination), true);
    const receiver = path.join(root, 'receiver');
    restoreLyraCredentials(receiver, destination);
    restoreLyra(receiver, snapshot);
    restoreLyra(receiver, snapshot);
    const db = openDb(path.join(receiver, 'music.db'));
    try {
      assert.equal(db.prepare('SELECT outcome FROM tracks').get().outcome, 'like');
      assert.equal(db.prepare('SELECT spotify_id FROM plays').get().spotify_id, 't');
      assert.equal(db.prepare('SELECT kind FROM runs').get().kind, 'daily');
    } finally { db.close(); }
    assert.deepEqual(captureLyra(receiver), snapshot);
    writer.exec("DELETE FROM tracks");
    migrateLyra(source, destination);
    assert.deepEqual(captureLyra(destination), snapshot);
  } finally { writer.close(); }
});

test('cross-version restore accepts only a SQLite writer stamp difference', t => {
  const root = fixture(t);
  const source = path.join(root, 'source');
  const target = path.join(root, 'target');
  const db = openDb(path.join(source, 'music.db'));
  db.prepare('INSERT INTO known VALUES (?)').run('saved');
  db.close();
  const original = captureLyra(source);
  const bytes = Buffer.from(original['music.db'], 'base64');
  bytes.writeUInt32BE(bytes.readUInt32BE(96) === 3054001 ? 3050002 : 3054001, 96);
  const files = () => ({ 'music.db': bytes.toString('base64') });
  restoreLyra(target, files());
  assert.deepEqual(captureLyra(target), original);
  for (const offset of [95, 1000]) {
    bytes[offset] ^= 1;
    assert.throws(() => restoreLyra(target, files()), /Noncanonical/);
    bytes[offset] ^= 1;
  }
  bytes.writeUInt32BE(0, 96);
  assert.throws(() => restoreLyra(target, files()), /Noncanonical/);
  assert.deepEqual(captureLyra(target), original);
});

test('checkout migration restores a snapshot-only database and identifies competing paths', t => {
  const root = fixture(t);
  const checkout = path.join(root,'data-project-atlas','apps','lyra');
  const legacy = path.join(root,'legacy');
  const db = openDb(path.join(legacy,'music.db'));
  logRun(db,'daily',{today:'2026-12-11'});
  db.close();
  fs.mkdirSync(checkout,{recursive:true});
  fs.copyFileSync(path.join(legacy,'music.db'),path.join(checkout,'music.db.snapshot'));
  const changed = openDb(path.join(legacy,'music.db'));
  logRun(changed,'later',{});
  changed.close();
  const second = path.join(root,'second');
  fs.mkdirSync(second);
  fs.copyFileSync(path.join(checkout,'music.db.snapshot'),path.join(second,'music.db'));
  assert.throws(() => migrateLyra([legacy,second],checkout), e => e.message.includes(path.join(legacy,'music.db')) && e.message.includes(path.join(second,'music.db')));
  const adopted = path.join(root,'adopted');
  migrateLyra([checkout,legacy],adopted);
  assert.deepEqual(captureLyra(adopted), captureLyra(legacy));
  migrateLyra([],checkout);
  const live = new DatabaseSync(path.join(checkout,'music.db'),{readOnly:true});
  try { assert.equal(live.prepare('SELECT kind FROM runs').get().kind,'daily'); }
  finally { live.close(); }
});

test('invalid data leaves a clean retry and a missing credential blocks a receiver', t => {
  const root = fixture(t);
  const source = path.join(root, 'source'), target = path.join(root, 'target');
  const db = openDb(path.join(source, 'music.db'));
  db.close();
  const files = captureLyra(source);
  assert.throws(() => restoreLyra(target, {'music.db': Buffer.from('broken database').toString('base64')}));
  assert.deepEqual(captureLyra(target), {});
  assert.throws(() => checkLyraCredentials(target), /Spotify/);
  restoreLyra(target, files);
  assert.deepEqual(captureLyra(target), files);
});

test('hourly poll coalesces overlapping work, retries failure, and remembers successful catchup', async () => {
  const db = openDb(':memory:');
  try {
    let runs = 0;
    const sp = { recentlyPlayed: async () => { if (!runs++) throw new Error('offline'); return [{id:'s', playedAt:'t'}]; } };
    await assert.rejects(catchUpPlays(db, sp, 1));
    await Promise.all([catchUpPlays(db, sp, 1), catchUpPlays(db, sp, 1)]);
    await catchUpPlays(db, sp, 2);
    assert.equal(runs, 2);
    assert.equal(db.prepare('SELECT count(*) AS n FROM plays').get().n, 1);
  } finally { db.close(); }
});

test('drain cancels scheduled jobs and awaits an admitted background write', async () => {
  const jobs = lifecycle();
  let release, written = false;
  const hold = new Promise(resolve => { release = resolve; });
  jobs.run(async () => { await hold; written = true; });
  jobs.later(() => assert.fail('timer fired'), 0);
  const idle = jobs.drain().then(() => assert.equal(written, true));
  await jobs.run(() => assert.fail('admitted during drain'));
  release();
  await idle;
});

test('paired direct entry refused and supervised child drains through IPC', {timeout: 20000}, async t => {
  const root = fixture(t);
  const data = path.join(root, 'data-project-atlas', 'apps', 'lyra');
  fs.writeFileSync(path.join(root, 'director-paired'), '');
  fs.mkdirSync(data, {recursive:true, mode:0o700});
  fs.writeFileSync(path.join(data, 'spotify.local.json'), JSON.stringify({spotify_tokens:{refresh:'offline-fixture'}}), {mode:0o600});
  const env = { ...process.env, MUSIC_DATA:data, ATLAS_DATA:root, ATLAS_APP_DATA:data, MUSIC_HOST_LABEL:'Hub', MUSIC_CONNECT_RECEIVER:'Hub audio', PORT:'0', HOST:'127.0.0.1' };
  assert.throws(() => checkLaunch(data, env, false), /runner/);
  assert.throws(() => checkLaunch(data, env, true), /ownership grant/);
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({handoverDevice:'laptop'}));
  fs.writeFileSync(path.join(root, 'lyra-peer.json'), JSON.stringify({device:'laptop',owner:'laptop',prepared:true,epoch:1,revision:1}));
  const child = fork(new URL('../server/index.js', import.meta.url), { env, stdio:['ignore','ignore','pipe','ipc'], execArgv:[] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const exit = once(child, 'exit');
  const [ready] = await once(child, 'message');
  assert.equal(ready.atlas, 'ready');
  const origin = 'http://127.0.0.1:' + ready.port;
  const { playbackHost } = await (await fetch(origin + '/api/status')).json();
  assert.equal(playbackHost.label, 'Hub');
  assert.equal(playbackHost.receiver, 'Hub audio');
  const stale = await fetch(origin + '/api/host/speaker', {method:'POST', body:JSON.stringify({id:'retired-pi'})});
  assert.equal(stale.status, 409);
  const request = http.request({
    hostname:'127.0.0.1', port:ready.port, method:'POST', path:'/api/mood',
    headers:{expect:'100-continue', connection:'close'},
  });
  request.flushHeaders();
  await once(request, 'continue');
  request.write('{"mood":');
  const drained = once(child, 'message');
  child.send({atlas:'drain'});
  const response = once(request, 'response');
  request.end('"last write"}');
  const [res] = await response;
  assert.equal(res.statusCode, 200);
  res.resume();
  assert.deepEqual((await drained)[0], {atlas:'drained'});
  assert.equal((await exit)[0], 0);
  const db = openDb(path.join(data, 'music.db'));
  try { assert.equal(db.prepare("SELECT value FROM kv WHERE key='mood'").get().value, '"last write"'); }
  finally { db.close(); }
});
