// Hörspiele tab: the Sherlock Holmes library from the Pi, played through Spotify without
// the Spotify app. Control goes straight from this page to Spotify's player API (with a
// short-lived token from the Pi); the page can also be a speaker itself ("Music AI",
// Spotify's Web Playback SDK). Where you are in each case is saved on the Pi.
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const mmss = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const toast = msg => window.musicToast ? window.musicToast(msg) : console.log(msg);

let lib = { series: [], albums: [] };
let filter = 'all';
let tokenCache = null;
let sdk = null, localDevice = null, sdkLoading = false;
let state = null;            // last /me/player answer
let stateAt = 0;             // when it came
let polling = null, ticking = null;
let opened = false;

/* ---------- Spotify ---------- */
async function token(force) {
  if (!force && tokenCache && tokenCache.expires - Date.now() > 60e3) return tokenCache.token;
  const r = await fetch('/api/spotify/token');
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'no token');
  tokenCache = await r.json();
  return tokenCache.token;
}

async function sp(method, path, body, retry = true) {
  const r = await fetch('https://api.spotify.com/v1' + path, {
    method,
    headers: { authorization: `Bearer ${await token()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401 && retry) { await token(true); return sp(method, path, body, false); }
  if (r.status === 204 || r.status === 202) return null;
  const j = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error(j?.error?.message || `Spotify ${r.status}`); e.status = r.status; throw e; }
  return j;
}

/* ---------- the page as a speaker ---------- */
function loadSdk() {
  if (sdk || sdkLoading) return;
  sdkLoading = true;
  window.onSpotifyWebPlaybackSDKReady = () => {
    sdk = new window.Spotify.Player({ name: 'Music AI', getOAuthToken: cb => token().then(cb).catch(() => {}), volume: 0.8 });
    sdk.addListener('ready', ({ device_id }) => { localDevice = device_id; renderDevice(); });
    sdk.addListener('not_ready', () => { localDevice = null; renderDevice(); });
    sdk.addListener('player_state_changed', () => poll());
    for (const ev of ['initialization_error', 'authentication_error', 'account_error']) {
      sdk.addListener(ev, ({ message }) => { console.warn(ev, message); $('hs-local-note').textContent = `This browser can't play by itself (${message}). Pick a speaker instead.`; });
    }
    sdk.connect();
  };
  const s = document.createElement('script');
  s.src = 'https://sdk.scdn.co/spotify-player.js';
  document.head.appendChild(s);
}

/* ---------- library ---------- */
async function loadLibrary() {
  lib = await (await fetch('/api/hs/library')).json();
  renderList();
  if (lib.syncing || !lib.albums.length) {
    $('hs-sync').textContent = 'Loading the series from Spotify… (a minute or two the first time)';
    setTimeout(loadLibrary, 5000);
  } else $('hs-sync').textContent = '';
}

const seriesName = key => lib.series.find(s => s.key === key)?.name || key;
function progressText(a) {
  const p = a.progress;
  if (!p) return '';
  if (p.done) return '<span class="hs-done">heard ✓</span>';
  return `<span class="hs-cont">continue: part ${p.n || '?'}, ${mmss(p.positionMs)}</span>`;
}

function renderList() {
  const q = $('hs-q').value.trim().toLowerCase();
  const nums = q.match(/[0-9]+/)?.[0];
  const text = q.split(/[ ]+/).filter(w => w !== 'fall' && !/^[0-9]+$/.test(w)).join(' ').trim();
  const shown = lib.albums.filter(a => (filter === 'all' || a.series === filter)
    && (!text || a.title.toLowerCase().includes(text) || seriesName(a.series).toLowerCase().includes(text))
    && (!nums || String(a.fall) === nums));
  const cont = lib.albums.filter(a => a.progress && !a.progress.done).sort((a, b) => b.progress.at - a.progress.at).slice(0, 3);
  $('hs-continue').innerHTML = cont.length && !q ? `<h2>Continue</h2>${cont.map(row).join('')}` : '';
  $('hs-list').innerHTML = shown.map(row).join('') || (lib.albums.length ? '<p class="muted">Nothing found.</p>' : '');
}

function row(a) {
  const playing = state?.item?.album?.id === a.id;
  return `<button class="hs-row${playing ? ' playing' : ''}" data-id="${a.id}">
    <img src="${esc(a.image || '')}" alt="" loading="lazy">
    <span class="hs-meta"><b>Fall ${a.fall}: ${esc(a.title)}</b><small>${esc(seriesName(a.series))} · ${a.tracks || '?'} parts ${progressText(a)}</small></span>
  </button>`;
}

/* ---------- playing ---------- */
const deviceKey = 'hs-device';
function chosenDevice() { return localStorage.getItem(deviceKey); }

async function ensureDevice() {
  let id = chosenDevice();
  const { devices } = await sp('GET', '/me/player/devices');
  if (id && !devices.some(d => d.id === id) && id !== localDevice) id = null;
  if (!id) id = devices.find(d => d.is_active)?.id || localDevice || devices[0]?.id;
  if (!id) { openDevices(); throw new Error('Pick a speaker first'); }
  return id;
}

// Plays a Spotify context (an album, a playlist, Liked Songs) on the chosen speaker.
// shuffle: true/false sets Spotify's shuffle first (Hörspiele always play in order).
async function playContext(body, { shuffle = false } = {}) {
  if (sdk && chosenDevice() === localDevice) sdk.activateElement?.();
  const device = await ensureDevice();
  const play = () => sp('PUT', `/me/player/play?device_id=${device}`, body);
  try { await sp('PUT', `/me/player/shuffle?state=${shuffle}&device_id=${device}`); } catch { /* no active device yet */ }
  try { await play(); }
  catch (e) {
    if (e.status !== 404) throw e;
    await sp('PUT', '/me/player', { device_ids: [device], play: false });
    await new Promise(r => setTimeout(r, 600));
    await sp('PUT', `/me/player/shuffle?state=${shuffle}&device_id=${device}`).catch(() => {});
    await play();
  }
  localStorage.setItem(deviceKey, device);
  setTimeout(poll, 500);
}

async function playAlbum(a) {
  const p = a.progress && !a.progress.done ? a.progress : null;
  try {
    await playContext({ context_uri: a.uri, offset: p ? { uri: p.trackUri } : { position: 0 }, position_ms: p ? Math.max(0, p.positionMs - 3000) : 0 });
  } catch (e) { toast(e.message); }
}

/* ---------- music: Liked Songs and the Discovery playlist ---------- */
let music = { user: null, playlistId: null, likedTotal: null };

async function playMusic(which, shuffle) {
  try {
    if (which === 'discovery') {
      if (!music.playlistId) throw new Error('No Discovery playlist yet');
      const start = shuffle ? Math.floor(Math.random() * 30) : 0;
      await playContext({ context_uri: `spotify:playlist:${music.playlistId}`, offset: { position: start } }, { shuffle });
      return;
    }
    // Liked Songs is the context spotify:user:<id>:collection; if Spotify refuses it, the
    // newest 50 liked songs are played as a list instead.
    const total = music.likedTotal || 1;
    const start = shuffle ? Math.floor(Math.random() * Math.min(total, 500)) : 0;
    try {
      await playContext({ context_uri: `spotify:user:${music.user}:collection`, offset: { position: start } }, { shuffle });
    } catch (e) {
      if (e.status !== 400 && e.status !== 404) throw e;
      const page = await sp('GET', '/me/tracks?limit=50');
      let uris = page.items.map(i => (i.track || i.item).uri);
      if (shuffle) uris = uris.sort(() => Math.random() - 0.5);
      await playContext({ uris }, { shuffle: false });
    }
  } catch (e) { toast(e.message); }
}

async function loadMusic(status) {
  music.user = status?.spotify?.user?.id || music.user;
  const url = status?.spotify?.playlistUrl || '';
  music.playlistId = url.split('/playlist/')[1]?.split('?')[0] || music.playlistId;
  try { music.likedTotal = (await sp('GET', '/me/tracks?limit=1')).total; } catch { /* shown without a count */ }
  $('mu-liked-count').textContent = music.likedTotal != null ? `${music.likedTotal} songs` : '';
  $('mu-disc-count').textContent = status?.lastPlaylistOn ? `today's 30 · ${status.lastPlaylistOn}` : '';
}

async function control(action) {
  if (sdk && chosenDevice() === localDevice) sdk.activateElement?.();
  try {
    const pos = livePosition();
    if (action === 'toggle') await sp('PUT', state?.is_playing ? '/me/player/pause' : '/me/player/play');
    if (action === 'next') await sp('POST', '/me/player/next');
    if (action === 'prev') await sp('POST', pos > 5000 ? `/me/player/seek?position_ms=0` : '/me/player/previous');
    if (action === 'back') await sp('PUT', `/me/player/seek?position_ms=${Math.max(0, pos - 15000)}`);
    if (action === 'fwd') await sp('PUT', `/me/player/seek?position_ms=${Math.round(pos + 15000)}`);
    if (action === 'toggle' && state) state.is_playing = !state.is_playing; // optimistic
    renderBar();
    setTimeout(poll, 350);
    if (action === 'toggle') saveNow();
  } catch (e) { toast(e.message); }
}

function livePosition() {
  if (!state) return 0;
  return state.progress_ms + (state.is_playing ? Date.now() - stateAt : 0);
}

async function poll() {
  try {
    state = await sp('GET', '/me/player?additional_types=episode');
    stateAt = Date.now();
  } catch (e) { if (e.status === 401 || e.status === 403) $('hs-local-note').textContent = e.message; }
  renderBar();
}

let lastSaved = 0;
function saveNow() {
  const it = state?.item;
  if (!it?.album || !lib.albums.some(a => a.id === it.album.id)) return;
  lastSaved = Date.now();
  fetch('/api/hs/progress', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ albumId: it.album.id, trackUri: it.uri, positionMs: livePosition() }) })
    .then(() => { const a = lib.albums.find(x => x.id === it.album.id); if (a) a.progress = { trackUri: it.uri, n: it.track_number, positionMs: livePosition(), done: false, at: Date.now() }; });
}

function renderBar() {
  const it = state?.item;
  $('hs-bar').classList.toggle('hidden', !it);
  document.body.classList.toggle('hs-on', Boolean(it));
  if (!it) return;
  const a = lib.albums.find(x => x.id === it.album?.id);
  $('hs-cover').src = it.album?.images?.[0]?.url || '';
  $('hs-title').textContent = a ? `Fall ${a.fall}: ${a.title}` : it.name;
  $('hs-part').textContent = a ? `Part ${it.track_number} of ${a.tracks || '?'}` : (it.artists || []).map(x => x.name).join(', ');
  $('hs-toggle').textContent = state.is_playing ? '⏸' : '▶';
  $('hs-shuffle').classList.toggle('on', Boolean(state.shuffle_state));
  const pos = livePosition(), dur = it.duration_ms || 1;
  if (!seeking) $('hs-seek').value = Math.min(1000, Math.round((pos / dur) * 1000));
  $('hs-time').textContent = `${mmss(pos)} / ${mmss(dur)}`;
  if (state.device && document.activeElement !== $('hs-vol')) $('hs-vol').value = state.device.volume_percent ?? 50;
  renderDevice();
  if (state.is_playing && Date.now() - lastSaved > 10000) saveNow();
  for (const el of document.querySelectorAll('.hs-row')) el.classList.toggle('playing', el.dataset.id === it.album?.id);
}

function renderDevice() {
  const d = state?.device;
  $('hs-device').textContent = d ? `🔊 ${d.id === localDevice ? 'This browser' : d.name}` : '🔊 Speaker';
}

/* ---------- speakers ---------- */
async function openDevices() {
  const sheet = $('hs-devices');
  sheet.classList.remove('hidden');
  $('hs-device-list').innerHTML = '<p class="muted small">Looking…</p>';
  try {
    const { devices } = await sp('GET', '/me/player/devices');
    const list = [...devices];
    if (localDevice && !list.some(d => d.id === localDevice)) list.unshift({ id: localDevice, name: 'Music AI', type: 'Computer' });
    $('hs-device-list').innerHTML = list.map(d => `<button class="hs-dev${d.is_active ? ' active' : ''}" data-dev="${d.id}">
      ${d.id === localDevice ? '💻 This browser' : `${d.type === 'Speaker' ? '🔈' : d.type === 'Smartphone' ? '📱' : d.type === 'TV' ? '📺' : '💻'} ${esc(d.name)}`}${d.is_active ? ' · playing' : ''}</button>`).join('')
      || '<p class="muted small">No speaker online. Open Spotify once on the speaker or phone, or wait for "This browser" to appear.</p>';
  } catch (e) { $('hs-device-list').innerHTML = `<p class="err small">${esc(e.message)}</p>`; }
}

async function pickDevice(id) {
  if (sdk && id === localDevice) sdk.activateElement?.();
  localStorage.setItem(deviceKey, id);
  $('hs-devices').classList.add('hidden');
  try { await sp('PUT', '/me/player', { device_ids: [id], play: Boolean(state?.is_playing) }); setTimeout(poll, 800); }
  catch (e) { toast(e.message); }
}

/* ---------- wiring ---------- */
let seeking = false;
export function initHoerspiele() {
  $('hs-q').oninput = renderList;
  for (const b of document.querySelectorAll('.hs-chip')) b.onclick = () => {
    filter = b.dataset.series;
    for (const c of document.querySelectorAll('.hs-chip')) c.classList.toggle('active', c === b);
    renderList();
  };
  document.addEventListener('click', e => {
    const r = e.target.closest('.hs-row');
    if (r) { const a = lib.albums.find(x => x.id === r.dataset.id); if (a) playAlbum(a); }
    const d = e.target.closest('.hs-dev');
    if (d) pickDevice(d.dataset.dev);
  });
  $('hs-toggle').onclick = () => control('toggle');
  $('hs-next').onclick = () => control('next');
  $('hs-prev').onclick = () => control('prev');
  $('hs-back').onclick = () => control('back');
  $('hs-fwd').onclick = () => control('fwd');
  $('hs-device').onclick = openDevices;
  $('hs-shuffle').onclick = async () => {
    try { await sp('PUT', `/me/player/shuffle?state=${!state?.shuffle_state}`); if (state) state.shuffle_state = !state.shuffle_state; renderBar(); }
    catch (e) { toast(e.message); }
  };
  for (const b of document.querySelectorAll('[data-music]')) b.onclick = () => playMusic(b.dataset.music, b.dataset.shuffle === '1');
  $('hs-devices-close').onclick = () => $('hs-devices').classList.add('hidden');
  $('hs-seek').oninput = () => { seeking = true; };
  $('hs-seek').onchange = async () => {
    const dur = state?.item?.duration_ms || 0;
    const to = Math.round(($('hs-seek').value / 1000) * dur);
    seeking = false;
    try { await sp('PUT', `/me/player/seek?position_ms=${to}`); state.progress_ms = to; stateAt = Date.now(); renderBar(); } catch (e) { toast(e.message); }
  };
  let volTimer;
  $('hs-vol').oninput = () => {
    clearTimeout(volTimer);
    volTimer = setTimeout(() => sp('PUT', `/me/player/volume?volume_percent=${$('hs-vol').value}`).catch(e => toast(e.message)), 250);
  };
}

// Called when the tab opens or closes.
export async function showHoerspiele(visible, status) {
  clearInterval(polling); clearInterval(ticking);
  if (!visible) return;
  const missing = status?.spotify?.missingScopes || [];
  const needs = !status?.spotify?.connected || missing.some(s => ['user-modify-playback-state', 'user-read-playback-state', 'streaming'].includes(s));
  $('hs-banner').classList.toggle('hidden', !needs);
  if (!opened) { opened = true; loadLibrary(); }
  if (needs) return;
  if (!missing.includes('streaming')) loadSdk();
  loadMusic(status);
  poll();
  polling = setInterval(() => { if (!document.hidden) poll(); }, 3000);
  ticking = setInterval(() => { if (state?.is_playing) renderBar(); }, 500);
}

export function pauseLocal() {
  if (sdk && state?.device?.id === localDevice && state?.is_playing) sdk.pause();
}
