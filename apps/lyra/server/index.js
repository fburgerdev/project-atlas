// app-music-ai: one small HTTP server. It holds the Spotify login, runs the morning job
// (the systemd timer calls POST /api/daily at 06:00 and POST /api/plays every hour),
// serves the swipe deck and its audio, and the page in public/.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openDb, getKv, setKv, logRun } from './db.js';
import { deezer } from './deezer.js';
import { addSeeds } from './picker.js';
import { artistStats, catchUpPlays } from './learn.js';
import { runDaily, isRunning, spotifyFor, localDate } from './daily.js';
import { refillDeck, deck, swipe, undo } from './swipe.js';
import * as hs from './hoerspiele.js';
import * as lib from './library.js';
import { synchronizer } from './sync.js';
import * as queue from './queue.js';
import * as claude from './claude.js';
import * as spotify from './spotify.js';
import { playbackHost, prepareOutput } from './pi.js';
import { lifecycle } from './lifecycle.js';
import { checkLaunch } from './launch.js';
import { checkLyraCredentials } from './handover.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT || 4800);
const HOST = process.env.HOST || '127.0.0.1';
const DATA = process.env.MUSIC_DATA || path.join(os.homedir(), '.local/share/app-music-ai');
const PUBLIC_URL = process.env.MUSIC_PUBLIC_URL || `http://127.0.0.1:${PORT}`;

if (checkLaunch(DATA)) checkLyraCredentials(DATA);
const outputFile = process.env.ATLAS_PRIVATE_DIR ? path.join(process.env.ATLAS_PRIVATE_DIR,'playback.env') : path.join(os.homedir(), '.config/app-music-ai/playback.env');
const audioEnv = { ...(fs.existsSync(outputFile) ? parseEnv(fs.readFileSync(outputFile, 'utf8')) : {}), ...process.env };
const hostOutput = playbackHost(os.hostname(), audioEnv);
const jobs = lifecycle();
const db = openDb(path.join(DATA, 'music.db'));
const sp = spotifyFor(db);
hs.migrate(db);
lib.migrate(db);
queue.migrate(db);
let queueLoop = null;
const spApi = (method, p, body) => spotify.api(db, method, p, body);
const sync = synchronizer({ db, host:hostOutput, jobs, prepare:() => prepareOutput(audioEnv),
  api:(method, path, body) => spotify.api(db, method, path, body, { tries:1, timeout:12000 }),
  kick:() => queueLoop?.kick() });
function syncHoerspiele() {
  if (!spotify.connected(db) || hs.isSyncing()) return;
  jobs.run(() => hs.sync(db, spApi, log)).catch(e => log(`hoerspiele sync: ${e.message}`));
}
const log = msg => console.log(new Date().toISOString(), msg);

// Library cache refreshes: never block a request, at most one at a time.
let libTimer = null;
function refreshLibrary(only = null, delay = 0) {
  if (!spotify.connected(db)) return;
  jobs.cancel(libTimer);
  libTimer = jobs.later(() => {
    return lib.refresh(db, spApi, { log, only })
      .then(() => (!only && hs.needsSync(db) && !hs.isSyncing() ? hs.sync(db, spApi, log) : null))
      .then(() => hs.prefetchTracks(db, spApi, log))
      .catch(e => log(`library: ${e.message}`));
  }, delay);
}
// Where you are in a Hörspiel is also saved from here, every 30 s while something plays
// (every 2 min otherwise), so it holds even when you listen through the Spotify app.
async function pollPlayer() {
  let next = 120e3;
  try {
    if (spotify.connected(db) && !spotify.missingScopes(db).includes('user-read-playback-state')) {
      const s = await spotify.api(db, 'GET', '/me/player');
      const albumId = s?.item?.album?.id;
      if (s?.is_playing && albumId && db.prepare('SELECT 1 FROM hs_albums WHERE id = ?').get(albumId)) {
        await hs.tracks(db, spApi, albumId);
        hs.saveProgress(db, { albumId, trackUri: s.item.uri, positionMs: s.progress_ms });
        next = 30e3;
      }
    }
  } catch (e) { log(`player poll: ${e.message}`); }
  jobs.later(pollPlayer, next);
}
function startDaily(force) {
  return jobs.run(() => runDaily(db, { deezer, sp, log, force }).then(r => { refreshLibrary('playlists', 5e3); return r; }).catch(e => {
    log(`daily: ${e.message}`);
    logRun(db, 'error', { today: localDate(), error: e.message });
    throw e;
  }));
}

let claudeRunning = false;
function maybeClaude() {
  if (claudeRunning || !claude.due(db) || !claude.enabled()) return;
  claudeRunning = true;
  jobs.run(() => claude.suggest(db, deezer, { log }))
    .catch(e => { log(`claude: ${e.message}`); logRun(db, 'error', { today: localDate(), error: `Claude: ${e.message}` }); })
    .finally(() => { claudeRunning = false; });
}

let refilling = null;
function topUpDeck() {
  refilling ||= jobs.run(() => refillDeck(db, deezer, { log })).catch(e => log(`deck: ${e.message}`)).finally(() => { refilling = null; });
  return refilling;
}

// Deezer preview links (they expire after ~15 min), by track id, for the audio proxy.
const previews = new Map();

function status() {
  const one = q => db.prepare(q).get().n;
  const runs = db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 12').all().map(r => ({ ...r, summary: JSON.parse(r.summary) }));
  return {
    running: isRunning(),
    paused: Boolean(getKv(db, 'paused')),
    artists: one('SELECT COUNT(*) AS n FROM artists'),
    seeds: db.prepare("SELECT name FROM artists WHERE source = 'seed' ORDER BY added_at").all().map(r => r.name),
    delivered: one("SELECT COUNT(*) AS n FROM tracks WHERE state = 'delivered'"),
    saved: one("SELECT COUNT(*) AS n FROM tracks WHERE outcome = 'like'"),
    lastPlaylistOn: getKv(db, 'last_playlist_on'),
    lastPlaylist: getKv(db, 'last_playlist', []),
    mood: getKv(db, 'mood'),
    runs,
    spotify: {
      clientId: getKv(db, 'spotify_client_id'),
      connected: spotify.connected(db),
      user: getKv(db, 'spotify_user'),
      redirectUri: spotify.redirectUri(PUBLIC_URL),
      playlistUrl: getKv(db, 'spotify_playlist_url'),
      missingScopes: spotify.missingScopes(db),
    },
    swipes: {
      right: one("SELECT COUNT(*) AS n FROM tracks WHERE state = 'swiped' AND outcome = 'like'"),
      left: one("SELECT COUNT(*) AS n FROM tracks WHERE state = 'swiped' AND outcome = 'skip'"),
    },
    claude: { provider: claude.provider(), enabled: claude.enabled(), everyDays: claude.EVERY_DAYS },
    playbackHost: hostOutput,
    playerSync: true,
  };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

async function readJson(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 1e5) throw new Error('body too large'); }
  return s ? JSON.parse(s) : {};
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname, m = req.method;

  if (p === '/api/health') return send(res, 200, { ok: true });
  if (p === '/api/status' && m === 'GET') return send(res, 200, status());

  if (p === '/api/seeds' && m === 'POST') {
    const { artists = [] } = await readJson(req);
    const names = artists.map(s => String(s).trim()).filter(Boolean).slice(0, 50);
    return send(res, 200, { added: await addSeeds(db, deezer, names) });
  }

  if (p === '/api/mood' && m === 'POST') {
    const { mood } = await readJson(req);
    setKv(db, 'mood', String(mood || '').trim().slice(0, 300) || null);
    return send(res, 200, { ok: true });
  }

  // ?force=1 makes a new playlist even if today's exists; ?wait=1 answers when it is done.
  if (p === '/api/daily' && m === 'POST') {
    const job = startDaily(url.searchParams.get('force') === '1');
    if (url.searchParams.get('wait') === '1') return send(res, 200, await job);
    job.catch(() => {});
    return send(res, 202, { started: true });
  }

  if (p === '/api/deck' && m === 'GET') {
    const n = Math.min(5, Number(url.searchParams.get('n') || 3));
    const cards = await deck(db, deezer, n, log);
    for (const c of cards) previews.set(c.id, { url: c.preview, at: Date.now() });
    topUpDeck();
    return send(res, 200, { cards: cards.map(({ preview, ...c }) => c) });
  }

  if (p === '/api/swipe' && m === 'POST') {
    const { id, direction } = await readJson(req);
    if (!spotify.connected(db) && direction === 'right') return send(res, 409, { error: 'Connect Spotify first' });
    const r = await swipe(db, { deezer, sp, id: Number(id), direction: direction === 'right' ? 'right' : 'left', log });
    if (r.saved) refreshLibrary('liked', 20e3);
    topUpDeck();
    maybeClaude();
    return send(res, r.error ? 404 : 200, r);
  }

  if (p === '/api/undo' && m === 'POST') return send(res, 200, await undo(db, { sp, log }));

  // The 30-second preview, through the Pi so the page can analyse it (same origin).
  const pm = p.match(/^\/api\/preview\/(\d+)$/);
  if (pm && m === 'GET') {
    const id = Number(pm[1]);
    let cached = previews.get(id);
    if (!cached || Date.now() - cached.at > 10 * 60e3) {
      const t = await deezer.getTrack(id);
      cached = { url: t.preview, at: Date.now() };
      previews.set(id, cached);
    }
    if (!cached.url) return send(res, 404, { error: 'no preview' });
    const upstream = await fetch(cached.url);
    if (!upstream.ok) { previews.delete(id); return send(res, 502, { error: `preview ${upstream.status}` }); }
    res.writeHead(200, { 'content-type': 'audio/mpeg', 'cache-control': 'private, max-age=600' });
    res.end(Buffer.from(await upstream.arrayBuffer()));
    if (previews.size > 200) for (const k of [...previews.keys()].slice(0, 100)) previews.delete(k);
    return;
  }

  // Sets the Claude API key. Only through the tailnet (tailscale serve adds the logged-in
  // user's name as a header; a plain local call has none), and only a key that Anthropic
  // accepts is stored.
  if (p === '/api/claude/key' && m === 'POST') {
    if (!req.headers['tailscale-user-login']) return send(res, 403, { error: 'only from the tailnet' });
    const key = String((await readJson(req)).key || '').trim();
    const file = process.env.MUSIC_ANTHROPIC_KEY_FILE;
    if (!file || !key) return send(res, 400, { error: 'no key or no key file configured' });
    const check = await fetch('https://api.anthropic.com/v1/models', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } });
    if (!check.ok) return send(res, 400, { error: `Anthropic rejected the key (${check.status})` });
    fs.writeFileSync(file, key, { mode: 0o600 });
    setKv(db, 'claude_last_run', 0);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/player/sync' && m === 'GET') return send(res, 200, sync.status(url.searchParams.get('client')));
  if (p === '/api/player/sync' && m === 'POST') {
    try { return send(res, 200, sync.accept(await readJson(req))); }
    catch (e) { return send(res, e.code ? 503 : 400, {error:e.message}); }
  }

  // Lyra's queue. Adding wakes the hand-over loop.
  if (p === '/api/queue' && m === 'GET') return send(res, 200, { items: queue.list(db) });
  if (p === '/api/queue' && m === 'POST') {
    const b = await readJson(req);
    if (!b.uri) return send(res, 400, { error: 'no uri' });
    queue.add(db, b, { first: Boolean(b.first) });
    queueLoop?.kick();
    return send(res, 200, { items: queue.list(db) });
  }
  if (p === '/api/queue/next' && m === 'POST') {
    const h = await queue.next(db, spApi);
    return send(res, 200, { played: h, items: queue.list(db) });
  }
  if (p === '/api/queue/clear' && m === 'POST') { queue.clear(db); return send(res, 200, { items: [] }); }
  const qm = p.match(/^\/api\/queue\/(\d+)(\/top)?$/);
  if (qm && m === 'DELETE') { queue.remove(db, Number(qm[1])); return send(res, 200, { items: queue.list(db) }); }
  if (qm && qm[2] && m === 'POST') { queue.toTop(db, Number(qm[1])); queueLoop?.kick(); return send(res, 200, { items: queue.list(db) }); }

  // What the page shows: which lists, in which order, and whether there is a shuffle button.
  if (p === '/api/prefs' && m === 'GET') return send(res, 200, getKv(db, 'prefs', {}));
  if (p === '/api/prefs' && m === 'POST') {
    const b = await readJson(req);
    const prefs = { ...getKv(db, 'prefs', {}), ...b };
    setKv(db, 'prefs', prefs);
    return send(res, 200, prefs);
  }
  // The whole library in one answer (lists with their tracks, the Hörspiele with their
  // parts), or { same: true } when the page already has this version.
  if (p === '/api/lib' && m === 'GET') {
    const v = lib.version(db);
    if (url.searchParams.get('v') === v) return send(res, 200, { same: true, version: v, refreshing: lib.isRefreshing() });
    const lists = lib.lists(db);
    const tracks = {};
    for (const l of lists) tracks[l.id] = lib.tracks(db, l.id).map(t => [t.uri, t.name, t.artists, t.album, t.image, t.ms]);
    return send(res, 200, {
      version: v, refreshing: lib.isRefreshing(), lists, tracks,
      hs: { series: hs.seriesInfo(), albums: hs.library(db), parts: hs.allTracks(db) },
    });
  }
  if (p === '/api/lib/refresh' && m === 'POST') {
    const age = Date.now() - getKv(db, 'lib_refreshed_at', 0);
    if (age > 60e3) refreshLibrary();
    return send(res, 202, { refreshing: true });
  }
  // Hörspiele. The browser SDK and live state reads use a short-lived token.
  if (p === '/api/spotify/token' && m === 'GET') {
    if (!spotify.connected(db)) return send(res, 409, { error: 'Spotify is not connected' });
    const t = await spotify.accessToken(db);
    return send(res, 200, { token: t, expires: getKv(db, 'spotify_tokens').expires });
  }
  if (p === '/api/hs/library' && m === 'GET') {
    if (hs.needsSync(db)) syncHoerspiele();
    return send(res, 200, { series: hs.seriesInfo(), albums: hs.library(db), syncing: hs.isSyncing() });
  }
  if (p === '/api/hs/sync' && m === 'POST') { syncHoerspiele(); return send(res, 202, { syncing: true }); }
  const hm = p.match(/^\/api\/hs\/album\/([A-Za-z0-9]+)\/tracks$/);
  if (hm && m === 'GET') return send(res, 200, { tracks: await hs.tracks(db, spApi, hm[1]) });
  const hpm = p.match(/^\/api\/hs\/progress\/([A-Za-z0-9]+)$/);
  if (hpm && m === 'DELETE') return send(res, 200, { cleared: hs.clearProgress(db, hpm[1]) });
  if (p === '/api/hs/progress' && m === 'POST') {
    const b = await readJson(req);
    return send(res, 200, { ok: hs.saveProgress(db, { albumId: String(b.albumId), trackUri: String(b.trackUri), positionMs: Number(b.positionMs) || 0 }) });
  }

  // Liked Songs: the heart in the player.
  if (p === '/api/like' && m === 'POST') {
    const { uri, liked, meta } = await readJson(req);
    if (!/^spotify:(track|episode):[A-Za-z0-9]+$/.test(String(uri))) return send(res, 400, { error: 'not a song' });
    if (liked) await spotify.saveToLibrary(db, [uri]); else await spotify.removeFromLibrary(db, [uri]);
    lib.setLiked(db, uri, Boolean(liked), meta || {});
    refreshLibrary('liked', 4e3);
    return send(res, 200, { liked: Boolean(liked), version: lib.version(db) });
  }

  if (p === '/api/host/speaker' && m === 'POST') {
    const host = hostOutput;
    const expected = await readJson(req);
    if (expected.id !== host.id || expected.receiver !== host.receiver)
      return send(res, 409, { error: 'Lyra moved. Check the output and try again.' });
    await prepareOutput(audioEnv);
    return send(res, 200, { host });
  }

  if (p === '/api/pause' && m === 'POST') {
    const { paused } = await readJson(req);
    setKv(db, 'paused', paused ? true : null);
    return send(res, 200, { paused: Boolean(paused) });
  }

  if (p === '/api/plays' && m === 'POST') {
    if (!spotify.connected(db)) return send(res, 200, { skipped: 'not connected' });
    return send(res, 200, { newPlays: await catchUpPlays(db, sp) });
  }

  if (p === '/api/artists' && m === 'GET') {
    const list = artistStats(db).sort((a, b) => b.score - a.score)
      .map(({ name, source, score, likes, played, removed, blocked, reason }) => ({ name, source, score: Math.round(score * 10) / 10, likes, played, removed, blocked, reason }));
    return send(res, 200, { artists: list });
  }

  if (p === '/api/spotify/client' && m === 'POST') {
    const { clientId } = await readJson(req);
    setKv(db, 'spotify_client_id', String(clientId || '').trim() || null);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/spotify/login' && m === 'GET') {
    res.writeHead(302, { location: spotify.loginUrl(db, PUBLIC_URL) });
    return res.end();
  }
  if (p === '/api/spotify/callback' && m === 'GET') {
    if (url.searchParams.get('error')) throw new Error(`Spotify said: ${url.searchParams.get('error')}`);
    await spotify.finishLogin(db, PUBLIC_URL, { code: url.searchParams.get('code'), state: url.searchParams.get('state') });
    syncHoerspiele();
    refreshLibrary(null, 2e3);
    queueLoop ||= queue.loop(db, spApi, log, jobs);
    // First connection: make the first playlist straight away.
    if (!getKv(db, 'last_playlist_on')) startDaily(false).catch(() => {});
    res.writeHead(302, { location: '/' });
    return res.end();
  }

  if (m === 'GET' && !p.startsWith('/api/')) {
    const pub = path.join(ROOT, 'public');
    const file = path.join(pub, p === '/' ? 'index.html' : path.normalize(p).replace(/^([/\\])+/, ''));
    if (!file.startsWith(pub) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
  }
  send(res, 404, { error: 'not found' });
}

const server = http.createServer((req, res) => {
  if (jobs.closed) return send(res, 503, { error: 'Lyra is draining' });
  jobs.run(() => handle(req, res)).catch(e => {
    log(`${req.method} ${req.url.split('?')[0]}: ${e.message}`);
    if (!res.headersSent) send(res, 500, { error: e.message });
  });
});
async function drain() {
  if (jobs.closed) return;
  const idle = jobs.drain();
  await Promise.all([idle, new Promise(resolve => server.close(resolve))]);
  db.close();
  if (process.connected) process.send({ atlas: 'drained' }, () => process.disconnect?.());
}
if (process.send) {
  process.on('message', msg => { if (msg?.atlas === 'drain') void drain(); });
  process.once('disconnect', drain);
}
server.listen(PORT, HOST, () => {
  if (jobs.closed) return;
  if (process.connected) process.send({ atlas: 'ready', port: server.address().port });
  log(`app-music-ai on http://${HOST}:${PORT} (public ${PUBLIC_URL}, data ${DATA}, claude ${claude.enabled() ? 'on' : 'off'})`);
  jobs.run(pollPlayer);
  if (spotify.connected(db)) queueLoop = queue.loop(db, spApi, log, jobs);
  refreshLibrary(null, 15e3);
  function periodicRefresh() {
    refreshLibrary();
    jobs.later(periodicRefresh, 30 * 60e3);
  }
  jobs.later(periodicRefresh, 30 * 60e3);
});
