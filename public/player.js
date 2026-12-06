// The player: everything that talks to Spotify's player. The page sends commands straight
// to Spotify (with a short-lived token from the Pi) and can be a speaker itself ("This
// device", Spotify's Web Playback SDK). A tap shows what is starting at once; the command
// goes out as soon as the token and a speaker are ready.
import { $, esc, mmss, icon, toast, store, getStatus, api, prefs } from './util.js';

const PLAYBACK_SCOPES = ['user-modify-playback-state', 'user-read-playback-state', 'streaming'];
let token = store.get('echo.token');
let sdk = null, localId = null, sdkWaiters = [];
let now = null, nowAt = 0;          // last answer of GET /me/player, and when it came
let pending = null;                 // what was tapped, shown until Spotify confirms it
let pendingPlay = null;             // a play waiting for a speaker to be chosen
let pollTimer = null, tickTimer = null;
let ready = false;
const listeners = [];
const deviceKey = 'echo.device';
let piName = 'Florians Pi';         // the Pi's Spotify Connect name (from /api/status)

export const onState = fn => listeners.push(fn);
export const current = () => now;
export const isReady = () => ready;

/* ---------- token and API ---------- */
async function getToken(force) {
  if (!force && token && token.expires - Date.now() > 90e3) return token.token;
  const r = await fetch('/api/spotify/token');
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Spotify is not connected');
  token = await r.json();
  store.set('echo.token', token);
  return token.token;
}

export async function sp(method, path, body, retry = true) {
  const r = await fetch('https://api.spotify.com/v1' + path, {
    method,
    headers: { authorization: `Bearer ${await getToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401 && retry) { await getToken(true); return sp(method, path, body, false); }
  if (r.status === 429 && retry) { await new Promise(res => setTimeout(res, 1500)); return sp(method, path, body, false); }
  if (r.status === 204 || r.status === 202) return null;
  const j = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error(j?.error?.message || `Spotify ${r.status}`); e.status = r.status; throw e; }
  return j;
}

/* ---------- this device ---------- */
function loadSdk() {
  if (sdk || window.onSpotifyWebPlaybackSDKReady) return;
  window.onSpotifyWebPlaybackSDKReady = () => {
    sdk = new window.Spotify.Player({ name: 'Echo', getOAuthToken: cb => getToken().then(cb).catch(() => {}), volume: 0.8 });
    sdk.addListener('ready', ({ device_id }) => { localId = device_id; sdkWaiters.splice(0).forEach(f => f()); renderDevice(); });
    sdk.addListener('not_ready', () => { localId = null; renderDevice(); });
    sdk.addListener('player_state_changed', () => setTimeout(poll, 200));
    for (const ev of ['initialization_error', 'authentication_error', 'account_error']) sdk.addListener(ev, ({ message }) => console.warn(ev, message));
    sdk.connect();
  };
  const s = document.createElement('script');
  s.src = 'https://sdk.scdn.co/spotify-player.js';
  document.head.appendChild(s);
}
const waitLocal = ms => localId ? Promise.resolve(localId) : new Promise(res => { const t = setTimeout(() => res(null), ms); sdkWaiters.push(() => { clearTimeout(t); res(localId); }); });
const activate = () => { try { sdk?.activateElement?.(); } catch { /* not needed everywhere */ } media.arm(); };

/* ---------- speakers ---------- */
// Spotify lists only speakers that are online right now; the page remembers the ones it has
// seen, so they stay in the list (marked offline) instead of vanishing.
function remembered() { return store.get('echo.devices', {}); }
async function onlineDevices() {
  const { devices = [] } = await sp('GET', '/me/player/devices') || {};
  const mem = remembered();
  for (const d of devices) if (d.id && d.id !== localId && d.name !== 'Echo') mem[d.name] = { id: d.id, name: d.name, type: d.type, seen: Date.now() };
  store.set('echo.devices', mem);
  return devices.filter(d => d.name !== 'Echo' || d.id === localId);
}

async function chooseDevice() {
  const chosen = store.get(deviceKey);
  let online = [];
  try { online = await onlineDevices(); } catch (e) { if (e.status === 401) throw e; }
  if (chosen === 'local') { const id = localId || await waitLocal(4000); if (id) return id; }
  const byName = chosen && online.find(d => d.name === chosen);
  if (byName) return byName.id;
  const active = online.find(d => d.is_active);
  if (active) return active.id;
  const id = localId || await waitLocal(2500);
  if (id) return id;
  if (online[0]) return online[0].id;
  return null;
}

export async function openDevices() {
  $('devices').classList.remove('hidden');
  const list = $('device-list');
  const draw = (online, note = '') => {
    const cur = now?.device;
    const rows = [];
    rows.push(`<button class="dev${cur && cur.id === localId ? ' cur' : ''}${localId ? '' : ' off'}" data-dev="local">${icon('phone')}<span>This device<small>${localId ? 'this phone or browser' : 'starting…'}</small></span></button>`);
    const shown = new Set();
    for (const d of online) {
      if (d.id === localId) continue;
      shown.add(d.name);
      rows.push(`<button class="dev${cur && cur.id === d.id ? ' cur' : ''}" data-dev="${esc(d.name)}">${icon(d.type === 'Smartphone' ? 'phone' : d.type === 'TV' ? 'tv' : d.type === 'Computer' ? 'computer' : 'speaker')}<span>${esc(d.name)}<small>${cur && cur.id === d.id ? 'playing' : 'online'}</small></span></button>`);
    }
    for (const d of Object.values(remembered()).sort((a, b) => b.seen - a.seen)) {
      if (shown.has(d.name) || Date.now() - d.seen > 60 * 864e5) continue;
      rows.push(`<button class="dev off" data-dev="${esc(d.name)}" data-off="1">${icon(d.type === 'Smartphone' ? 'phone' : d.type === 'Computer' ? 'computer' : 'speaker')}<span>${esc(d.name)}<small>offline · open Spotify on it once to wake it</small></span></button>`);
    }
    list.innerHTML = rows.join('') + (note ? `<p class="small muted">${note}</p>` : '');
  };
  draw([], 'Looking for speakers…');
  try { draw(await onlineDevices()); } catch (e) { draw([], esc(e.message)); }
}

async function pickDevice(name, offline) {
  activate();
  store.set(deviceKey, name);
  $('devices').classList.add('hidden');
  if (offline) { toast(`${name} is offline. Open Spotify on it once, then pick it again.`); return; }
  try {
    const id = name === 'local' ? (localId || await waitLocal(4000)) : (await onlineDevices()).find(d => d.name === name)?.id;
    if (!id) throw new Error('That speaker is not reachable right now');
    if (pendingPlay) { const p = pendingPlay; pendingPlay = null; await send(id, p.body); }
    else await sp('PUT', '/me/player', { device_ids: [id], play: Boolean(now?.is_playing) });
    setTimeout(poll, 600);
  } catch (e) { toast(e.message); }
}

// One tap to the Pi: the Pi connects its Bluetooth speaker first (it would take the song and
// fail without it), then playback moves there and keeps going where it was.
export async function toPi() {
  activate();
  if (now?.device?.name === piName) { toast(`Already playing on ${piName}`); return; }
  toast('Connecting the Pi\'s speaker…', 16000);
  let r;
  try { r = await api('/api/pi/speaker', {}); } catch (e) { toast(e.message); return; }
  if (r.device) piName = r.device;
  if (!r.ok) { toast(`${r.speaker || 'The speaker'} doesn't answer. Switch it on (or off your phone's Bluetooth), then tap Pi again.`, 5000); return; }
  try {
    const d = (await onlineDevices()).find(x => x.name === piName);
    if (!d) { toast(`${piName} isn't in Spotify's list right now`, 4000); return; }
    store.set(deviceKey, piName);
    if (pendingPlay) { const p = pendingPlay; pendingPlay = null; await send(d.id, p.body); }
    else if (now?.item) await sp('PUT', '/me/player', { device_ids: [d.id], play: Boolean(now.is_playing) });
    else { toast(`Plays on ${piName} from now on`); return; }
    toast(`Playing on ${piName}`);
    setTimeout(poll, 600); setTimeout(poll, 2000);
  } catch (e) { toast(e.message); }
}

/* ---------- Liked Songs: the heart ---------- */
let likedTest = () => false, onLikedChange = () => {};
const likedNow = new Map();          // what was tapped here, until the library has it
export const setLikedSource = (test, cb) => { likedTest = test; onLikedChange = cb; };
const isLiked = uri => likedNow.has(uri) ? likedNow.get(uri) : likedTest(uri);
const canLike = () => !pending && now?.item?.type === 'track' && !isSpoken();
async function toggleLike() {
  const it = now?.item;
  if (!canLike()) return;
  const on = !isLiked(it.uri);
  likedNow.set(it.uri, on);
  render();
  const meta = { name: it.name, artists: (it.artists || []).map(a => a.name).join(', '), album: it.album?.name, image: it.album?.images?.at(-1)?.url, ms: it.duration_ms };
  try {
    await api('/api/like', { uri: it.uri, liked: on, meta });
    toast(on ? 'Added to Liked Songs' : 'Removed from Liked Songs');
    onLikedChange(it.uri, on, meta);
  } catch (e) { likedNow.delete(it.uri); render(); toast(e.message); }
}

/* ---------- Echo's queue (kept on the Pi) ---------- */
let queueItems = [];
export async function loadQueue() {
  try { queueItems = (await api('/api/queue')).items; } catch { /* keep the last list */ }
  drawQueue();
  return queueItems;
}
export async function enqueue(item, first = false) {
  try {
    queueItems = (await api('/api/queue', { ...item, first })).items;
    toast(first ? `Plays next: ${item.name}` : `Added to queue: ${item.name}`);
    drawQueue();
  } catch (e) { toast(e.message); }
}
function drawQueue() {
  const n = queueItems.length;
  const b = $('sheet-queue');
  if (b) b.querySelector('b').textContent = n ? String(n) : '';
  if ($('queue').classList.contains('hidden')) return;
  const it = now?.item;
  $('queue-list').innerHTML = `${it ? `<div class="qhead">Now playing</div><div class="row"><div class="art sm" style="background-image:url('${esc(it.album?.images?.at(-1)?.url || it.images?.at(-1)?.url || '')}')"></div><div class="txt"><div class="t1">${esc(it.name)}</div><div class="t2">${esc((it.artists || []).map(a => a.name).join(', '))}</div></div></div>` : ''}
    <div class="qhead">Up next${n ? ` · ${n}` : ''}${n ? '<button class="btn small" data-qclear>Clear</button>' : ''}</div>
    ${n ? queueItems.map((q, i) => `<div class="row"><div class="art sm" style="background-image:url('${esc(q.image || '')}')"></div><div class="txt"><div class="t1">${esc(q.name || q.uri)}</div><div class="t2">${esc(q.artists || '')}</div></div>
      ${i ? `<button class="btn round sm" data-qtop="${q.id}" aria-label="Play next">${icon('top')}</button>` : ''}<button class="btn round sm" data-qdel="${q.id}" aria-label="Remove">${icon('x')}</button></div>`).join('')
      : '<p class="small muted">Empty. In a list, swipe a song right to add it here, or left to play it next.</p>'}`;
}
async function openQueue() { $('queue').classList.remove('hidden'); drawQueue(); await loadQueue(); }
/* ---------- playing ---------- */
// body: what to play (context_uri + offset + position_ms, or uris); meta: what to show
// until Spotify confirms (title, sub, image, ms, context); fallback: a second body to try
// if Spotify refuses the first (Liked Songs as a context).
export async function play(body, meta = {}, { shuffle = false, fallback = null } = {}) {
  activate();
  pending = { ...meta, at: Date.now() };
  render();
  openMini();
  try {
    const id = await chooseDevice();
    if (!id) { pendingPlay = { body }; openDevices(); toast('Pick where to play'); return; }
    await sp('PUT', `/me/player/shuffle?state=${shuffle}&device_id=${id}`).catch(() => {});
    try { await send(id, body); }
    catch (e) { if (fallback && (e.status === 400 || e.status === 404 || e.status === 403)) await send(id, fallback); else throw e; }
  } catch (e) { pending = null; render(); toast(e.message); }
}

async function send(id, body) {
  try { await sp('PUT', `/me/player/play?device_id=${id}`, body); }
  catch (e) {
    if (e.status !== 404) throw e;
    await sp('PUT', '/me/player', { device_ids: [id], play: false });
    await new Promise(r => setTimeout(r, 700));
    await sp('PUT', `/me/player/play?device_id=${id}`, body);
  }
  if (id === localId) store.set(deviceKey, 'local');
  setTimeout(poll, 400); setTimeout(poll, 1500);
}

export function livePos() {
  if (!now) return 0;
  return Math.min(now.item?.duration_ms || Infinity, now.progress_ms + (now.is_playing ? Date.now() - nowAt : 0));
}

async function control(action) {
  activate();
  try {
    const pos = livePos();
    if (action === 'play' || action === 'pause') action = (action === 'play') === Boolean(now?.is_playing) ? 'none' : 'toggle';
    if (action === 'toggle') {
      if (now?.is_playing) { now.is_playing = false; render(); await sp('PUT', '/me/player/pause'); }
      else { if (now) { now.is_playing = true; nowAt = Date.now(); render(); } await sp('PUT', '/me/player/play'); }
    }
    if (action === 'next') { if (queueItems.length) { await api('/api/queue/next', {}); loadQueue(); } else await sp('POST', '/me/player/next'); }
    if (action === 'prev') await sp(pos > 5000 ? 'PUT' : 'POST', pos > 5000 ? '/me/player/seek?position_ms=0' : '/me/player/previous');
    if (action === 'back') { await sp('PUT', `/me/player/seek?position_ms=${Math.max(0, Math.round(pos - 15000))}`); now.progress_ms = Math.max(0, pos - 15000); nowAt = Date.now(); }
    if (action === 'fwd') { await sp('PUT', `/me/player/seek?position_ms=${Math.round(pos + 15000)}`); now.progress_ms = pos + 15000; nowAt = Date.now(); }
    if (action === 'shuffle') { const s = !now?.shuffle_state; await sp('PUT', `/me/player/shuffle?state=${s}`); if (now) now.shuffle_state = s; }
    render();
    setTimeout(poll, 400);
  } catch (e) {
    if (e.status === 404) toast('Nothing is playing on a speaker right now');
    else toast(e.message);
  }
}

export const skip = dir => control(dir === 'prev' ? 'prev' : 'next');

export async function pauseIfLocal() {
  if (now?.is_playing && now.device?.id === localId) { try { await sp('PUT', '/me/player/pause'); } catch { /* ignore */ } }
}

export async function poll() {
  if (!ready) return;
  try {
    const s = await sp('GET', '/me/player?additional_types=episode');
    now = s; nowAt = Date.now();
    if (pending && s?.item && (Date.now() - pending.at > 1200 || s.item.name === pending.title)) pending = null;
    if (pending && Date.now() - pending.at > 15000) pending = null;
    vol.check();
  } catch (e) { if (e.status === 401) ready = false; }
  render();
  listeners.forEach(fn => { try { fn(now); } catch { /* a listener's problem */ } });
}

/* ---------- drawing ---------- */
let seeking = false;
let contextOpener = null;
let spokenTest = () => false;
export const setSpokenTest = fn => { spokenTest = fn; };
const isSpoken = () => now?.item?.type === 'episode' || spokenTest(now?.item) || Boolean(pending?.spoken);
export const setContextOpener = fn => { contextOpener = fn; };

function shown() {
  if (pending) return { title: pending.title, sub: pending.sub, image: pending.image, ms: pending.ms || 0, pos: pending.positionMs || 0, playing: true, starting: true, context: pending.context };
  const it = now?.item;
  if (!it) return null;
  return { title: it.name, sub: (it.artists || []).map(a => a.name).join(', ') || it.show?.name, image: it.album?.images?.[0]?.url || it.images?.[0]?.url, ms: it.duration_ms, pos: livePos(), playing: now.is_playing, context: now.context?.uri };
}

function openMini() { $('mini').classList.remove('hidden'); document.querySelectorAll('.screen').forEach(s => s.classList.add('with-mini')); }

export function render() {
  const v = shown();
  if (!v) { $('mini').classList.add('hidden'); document.querySelectorAll('.screen').forEach(s => s.classList.remove('with-mini')); vol.draw(); return; }
  openMini();
  const mini = $('mini');
  mini.querySelector('.art').style.backgroundImage = v.image ? `url("${v.image}")` : '';
  mini.querySelector('.t1').textContent = v.title || '';
  mini.querySelector('.t2').textContent = v.starting ? 'Starting…' : (v.sub || '');
  mini.querySelector('.pp').innerHTML = icon(v.playing ? 'pause' : 'play', true);
  mini.querySelector('.line i').style.width = `${v.ms ? Math.min(100, (v.pos / v.ms) * 100) : 0}%`;
  $('sheet-cover').style.backgroundImage = v.image ? `url("${v.image}")` : '';
  $('sheet-t1').textContent = v.title || '';
  $('sheet-t2').textContent = v.starting ? 'Starting…' : (v.sub || '');
  $('sheet-play').innerHTML = icon(v.playing ? 'pause' : 'play', true);
  wave.set(v.ms ? v.pos / v.ms : 0, v.playing && !isSpoken());
  $('sheet-pos').textContent = mmss(v.pos);
  $('sheet-dur').textContent = mmss(v.ms);
  const spoken = isSpoken();
  $('sheet-back').classList.toggle('hidden', !spoken);
  $('sheet-fwd').classList.toggle('hidden', !spoken);
  $('sheet-shuffle').classList.toggle('hidden', !prefs().shuffleButton);
  $('sheet-shuffle').classList.toggle('on', Boolean(now?.shuffle_state));
  $('sheet-shuffle').style.color = now?.shuffle_state ? 'var(--teal)' : '';
  vol.draw();
  const likeable = canLike(), liked = likeable && isLiked(now.item.uri);
  for (const b of [$('sheet-like'), mini.querySelector('.lk')]) {
    b.classList.toggle('hidden', !likeable);
    b.classList.toggle('on', liked);
    b.setAttribute('aria-label', liked ? 'Remove from Liked Songs' : 'Add to Liked Songs');
  }
  renderDevice();
  media.update(v);
}

/* ---------- the phone's media controls: notification and lock screen ----------
   Android shows them only for a page that plays sound itself. When the music plays on
   another speaker (the Pi), Echo plays a silent loop on the phone, so the phone shows the
   song, its cover and the speaker's name with play/pause, previous, next and a seek bar,
   and sends those taps back to Spotify. It starts with your first tap in Echo (browsers
   allow sound only after one) and stops on its own once nothing plays for a while. */
const media = (() => {
  const ms = 'mediaSession' in navigator ? navigator.mediaSession : null;
  let el = null, armed = false, lastKey = '', idleSince = 0;
  function silent() {
    if (el) return el;
    const rate = 8000, n = rate * 20, buf = new ArrayBuffer(44 + n * 2), d = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) d.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); d.setUint32(16, 16, true);
    d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, rate, true); d.setUint32(28, rate * 2, true);
    d.setUint16(32, 2, true); d.setUint16(34, 16, true); w(36, 'data'); d.setUint32(40, n * 2, true);
    el = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
    el.loop = true;
    el.setAttribute('playsinline', '');
    return el;
  }
  const remote = () => Boolean(now?.device && now.device.id !== localId);
  function handlers() {
    if (!ms) return;
    const on = (a, fn) => { try { ms.setActionHandler(a, fn); } catch { /* not supported here */ } };
    on('play', () => { silent().play().catch(() => {}); control('play'); });
    on('pause', () => control('pause'));
    on('previoustrack', () => control('prev'));
    on('nexttrack', () => control('next'));
    on('seekto', d => seek(Math.round(d.seekTime * 1000)));
  }
  function update(v) {
    if (!ms) return;
    if (!v) {
      ms.playbackState = 'none';
      if (el && !el.paused) el.pause();
      return;
    }
    const key = `${v.title}|${v.sub}|${v.image}|${deviceLabel()}`;
    if (key !== lastKey) {
      lastKey = key;
      ms.metadata = new MediaMetadata({ title: v.title || '', artist: v.sub || '', album: deviceLabel() || 'Echo', artwork: v.image ? [{ src: v.image, sizes: '640x640', type: 'image/jpeg' }] : [{ src: '/icon.svg', sizes: '512x512', type: 'image/svg+xml' }] });
    }
    const spoken = isSpoken();
    try { ms.setActionHandler('seekbackward', spoken ? () => control('back') : null); ms.setActionHandler('seekforward', spoken ? () => control('fwd') : null); } catch { /* not supported */ }
    ms.playbackState = v.playing ? 'playing' : 'paused';
    if (v.ms && ms.setPositionState) { try { ms.setPositionState({ duration: v.ms / 1000, position: Math.min(v.pos, v.ms) / 1000, playbackRate: 1 }); } catch { /* bad numbers mid-change */ } }
    if (!armed) return;
    // The silent loop runs while something plays on another speaker. Paused, it stays
    // paused (the controls stay, with a play button) and is let go after 30 minutes.
    if (v.playing && remote()) { idleSince = 0; if (silent().paused) silent().play().catch(() => {}); }
    else if (el && !el.paused) el.pause();
    if (!v.playing) { idleSince ||= Date.now(); if (Date.now() - idleSince > 30 * 60e3) ms.playbackState = 'none'; }
  }
  return {
    arm() { if (armed || !ms) return; armed = true; handlers(); if (now?.is_playing && remote()) silent().play().catch(() => {}); },
    update,
    active: () => Boolean(el && !el.paused),
  };
})();

/* ---------- volume of a remote speaker (the Pi, a Connect speaker) ----------
   Spotify takes a volume command at once but reports the new value only seconds later, so
   the bar used to jump back to the old value. Now the value you set is the one shown until
   Spotify reports it back: while it waits, the bar pulses and shows "setting…"; if Spotify
   hasn't taken it after a few seconds the command goes out again (up to 4 times). Only if
   all of that fails does the bar go back to what the speaker really has, with a message.
   Two controls share it: the bar in the full player and a slim rail on the left edge of
   every screen (drag up or down). Hidden when this device plays: its own buttons do that. */
const vol = (() => {
  const TOL = 3, MAX = 4, WAIT = 2500;
  let target = null, state = 'idle', attempts = 0, sentAt = 0, devId = null, timer = 0, failTimer = 0;
  let railDrag = null, rangeDrag = false;
  const remoteVol = () => Boolean(now?.device && now.device.id !== localId && now.device.supports_volume !== false);
  const value = () => target ?? now?.device?.volume_percent ?? 60;

  function set(v) {
    if (!remoteVol()) return;
    v = Math.max(0, Math.min(100, Math.round(v)));
    if (target === v && state !== 'failed') return;
    target = v; devId = now.device.id; attempts = 0; state = 'sending';
    clearTimeout(timer); clearTimeout(failTimer);
    timer = setTimeout(send, 160);
    draw();
  }
  async function send() {
    if (target == null) return;
    const v = target;
    state = 'sending'; attempts++; draw();
    try {
      await sp('PUT', `/me/player/volume?volume_percent=${v}${devId ? `&device_id=${devId}` : ''}`);
      if (target !== v) return;              // a newer value took over
      state = 'confirming'; sentAt = Date.now(); draw();
      setTimeout(poll, 800); setTimeout(poll, WAIT + 200);
    } catch (e) {
      if (target !== v) return;
      if (attempts < MAX) timer = setTimeout(send, 700 * attempts);
      else fail(e.message);
    }
  }
  function fail(why) {
    state = 'failed'; draw();
    toast(`Volume didn't reach ${now?.device?.name || 'the speaker'}${why ? ` (${why})` : ''}`, 3500);
    failTimer = setTimeout(() => { target = null; state = 'idle'; draw(); }, 2500);
  }
  // After every poll: is the value there yet? If not, and it's been a while, send it again.
  function check() {
    if (target == null || state === 'failed') return;
    if (!now?.device || now.device.id !== devId) { target = null; state = 'idle'; clearTimeout(timer); return; }
    if (state !== 'confirming') return;
    const a = now.device.volume_percent;
    if (a != null && Math.abs(a - target) <= TOL) { target = null; state = 'idle'; return; }
    if (Date.now() - sentAt > WAIT) { if (attempts < MAX) { clearTimeout(timer); send(); } else fail(''); }
  }

  function draw() {
    const on = remoteVol();
    const v = value(), busy = target != null && state !== 'failed';
    const range = $('sheet-vol'), pct = $('sheet-volpct');
    range.classList.toggle('hidden', !on);
    pct.classList.toggle('hidden', !on);
    if (on && !rangeDrag) range.value = v;
    range.style.setProperty('--v', `${v}%`);
    range.classList.toggle('pending', busy);
    range.classList.toggle('failed', state === 'failed');
    pct.textContent = busy ? `${v}% · setting…` : state === 'failed' ? 'not set' : `${v}%`;
    pct.classList.toggle('pending', busy);
    // The rail: on every screen but Swipe, whenever the mini player shows.
    const rail = $('vol-rail'), mini = $('mini');
    const railOn = on && !mini.classList.contains('hidden') && mini.style.display !== 'none';
    rail.classList.toggle('hidden', !railOn);
    document.body.classList.toggle('vol-rail', railOn);
    if (!railOn) return;
    rail.querySelector('.fill').style.height = `${railDrag ? railDrag.v : v}%`;
    rail.classList.toggle('pending', busy && !railDrag);
    rail.classList.toggle('failed', state === 'failed');
    rail.querySelector('.bub').textContent = `${railDrag ? railDrag.v : v}%${busy && !railDrag ? ' …' : ''}`;
  }

  function bind() {
    const range = $('sheet-vol');
    range.addEventListener('pointerdown', () => { rangeDrag = true; });
    const rangeUp = () => { rangeDrag = false; };
    range.addEventListener('pointerup', rangeUp); range.addEventListener('pointercancel', rangeUp); range.addEventListener('change', rangeUp);
    range.addEventListener('input', () => { range.style.setProperty('--v', `${range.value}%`); set(Number(range.value)); });
    // The rail follows the finger relative to where it started, so touching it doesn't jump.
    const rail = $('vol-rail'), track = rail.querySelector('.track');
    rail.addEventListener('pointerdown', e => {
      activate();
      rail.setPointerCapture(e.pointerId);
      railDrag = { y0: e.clientY, v0: value(), v: value(), h: track.getBoundingClientRect().height || 200, moved: false };
      rail.classList.add('active');
      draw();
    });
    rail.addEventListener('pointermove', e => {
      if (!railDrag) return;
      const dy = e.clientY - railDrag.y0;
      if (Math.abs(dy) > 3) railDrag.moved = true;
      railDrag.v = Math.max(0, Math.min(100, Math.round(railDrag.v0 - (dy / railDrag.h) * 100)));
      draw();
      set(railDrag.v);
    });
    const up = () => {
      if (!railDrag) return;
      const d = railDrag; railDrag = null;
      if (d.moved) set(d.v);
      setTimeout(() => { if (!railDrag) rail.classList.remove('active'); draw(); }, d.moved ? 900 : 1400);
      draw();
    };
    rail.addEventListener('pointerup', up);
    rail.addEventListener('pointercancel', up);
  }
  return { draw, check, bind };
})();
export const refreshVolume = () => vol.draw();

async function seek(to) {
  try { await sp('PUT', `/me/player/seek?position_ms=${to}`); if (now) { now.progress_ms = to; nowAt = Date.now(); } render(); }
  catch (e) { toast(e.message); }
}

/* ---------- the progress line: a moving wave while music plays (flat for spoken word) ---------- */
const wave = (() => {
  let frac = 0, live = false, phase = 0, raf = 0, amp = 0, dragging = false;
  const cv = () => $('sheet-wave');
  function draw() {
    const c = cv();
    if (!c) return;
    const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
    if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    // Like Android's media player: a thick bar whose played part carries a soft hill that
    // drifts along while music plays, and flattens when paused or for spoken word.
    const base = h - 9, x = Math.max(0, Math.min(w, frac * w));
    amp += ((live ? 8 : 0) - amp) * 0.08;
    const LAMBDA = 240;
    const hill = px => {
      const taper = Math.min(1, px / 28, Math.max(0, x - px) / 28);
      return base - amp * taper * Math.pow(0.5 - 0.5 * Math.cos((2 * Math.PI * px) / LAMBDA - phase), 1.6);
    };
    g.lineCap = 'round';
    if (x > 1 && amp > 0.05) {
      g.fillStyle = 'rgba(201,195,245,.38)';
      g.beginPath(); g.moveTo(0, base);
      for (let px = 0; px <= x; px += 2) g.lineTo(px, hill(px));
      g.lineTo(x, base); g.closePath(); g.fill();
    }
    g.lineWidth = 6;
    g.strokeStyle = 'rgba(255,255,255,.16)';
    g.beginPath(); g.moveTo(Math.max(3, x), base); g.lineTo(w - 3, base); g.stroke();
    g.strokeStyle = '#c9c3f5';
    if (x > 3) { g.beginPath(); g.moveTo(3, base); g.lineTo(x, base); g.stroke(); }
    g.fillStyle = '#ebe8ff';
    g.beginPath(); g.arc(Math.max(9, Math.min(w - 9, x)), base, dragging ? 11 : 9, 0, Math.PI * 2); g.fill();
    if (live) phase += 0.025;
    raf = (live || amp > 0.05) && $('sheet').classList.contains('open') ? requestAnimationFrame(draw) : 0;
  }
  function seekTo(e) {
    const c = cv(), r = c.getBoundingClientRect();
    frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    $('sheet-pos').textContent = mmss(frac * (now?.item?.duration_ms || 0));
    if (!raf) draw();
  }
  return {
    set(f, isLive) { if (dragging) return; frac = f; live = isLive; if (!raf) draw(); },
    kick() { if (!raf) draw(); },
    bind() {
      const c = cv();
      c.addEventListener('pointerdown', e => { dragging = true; seeking = true; c.setPointerCapture(e.pointerId); seekTo(e); });
      c.addEventListener('pointermove', e => { if (dragging) seekTo(e); });
      const up = async () => {
        if (!dragging) return;
        dragging = false; seeking = false;
        const to = Math.round(frac * (now?.item?.duration_ms || 0));
        try { await sp('PUT', `/me/player/seek?position_ms=${to}`); if (now) { now.progress_ms = to; nowAt = Date.now(); } render(); } catch (e) { toast(e.message); }
      };
      c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    },
  };
})();
function deviceLabel() {
  const d = now?.device;
  if (!d) return null;
  return d.id === localId ? 'This device' : d.name;
}
export function renderDevice() {
  const label = deviceLabel();
  $('sheet-device').querySelector('span').textContent = label || 'Choose a speaker';
  for (const el of document.querySelectorAll('[data-device-chip]')) {
    el.innerHTML = `${icon('speaker', false, 16)}<span>${esc(label || 'Speaker')}</span>`;
    el.classList.toggle('live', Boolean(now?.is_playing));
  }
  for (const el of document.querySelectorAll('[data-pi]')) el.classList.toggle('on', now?.device?.name === piName);
}

export function openSheet() {
  if ($('sheet').classList.contains('open')) return; setTimeout(() => wave.kick(), 50); $('sheet').classList.add('open'); $('sheet').setAttribute('aria-hidden', 'false'); history.pushState({ sheet: true }, ''); }
export function closeSheet(fromHistory) {
  if (!$('sheet').classList.contains('open')) return false;
  $('sheet').classList.remove('open'); $('sheet').setAttribute('aria-hidden', 'true');
  if (!fromHistory) history.back();
  return true;
}

/* ---------- start ---------- */
export async function init() {
  $('mini').addEventListener('click', e => { if (Date.now() - (window.echoSwipedAt?.() || 0) < 400) return; if (e.target.closest('.pp')) control('toggle'); else if (e.target.closest('.lk')) toggleLike(); else openSheet(); });
  $('sheet-like').onclick = toggleLike;
  document.addEventListener('click', e => { if (e.target.closest('[data-pi]')) toPi(); });
  $('sheet-close').onclick = () => closeSheet();
  $('sheet-list').onclick = () => { const uri = now?.context?.uri; closeSheet(); if (uri && contextOpener) contextOpener(uri); };
  $('sheet-play').onclick = () => control('toggle');
  $('sheet-next').onclick = () => control('next');
  $('sheet-prev').onclick = () => control('prev');
  $('sheet-back').onclick = () => control('back');
  $('sheet-fwd').onclick = () => control('fwd');
  $('sheet-shuffle').onclick = () => control('shuffle');
  $('sheet-device').onclick = openDevices;
  $('devices-close').onclick = () => $('devices').classList.add('hidden');
  $('devices').addEventListener('click', e => {
    if (e.target === $('devices')) $('devices').classList.add('hidden');
    const b = e.target.closest('[data-dev]');
    if (b) pickDevice(b.dataset.dev, b.dataset.off === '1');
  });
  document.addEventListener('click', e => { if (e.target.closest('[data-device-chip]')) openDevices(); });
  wave.bind();
  $('sheet-queue').onclick = openQueue;
  $('queue-close').onclick = () => $('queue').classList.add('hidden');
  $('queue').addEventListener('click', async e => {
    if (e.target === $('queue')) return $('queue').classList.add('hidden');
    const t = e.target.closest('[data-qtop]'), d = e.target.closest('[data-qdel]'), cl = e.target.closest('[data-qclear]');
    try {
      if (t) queueItems = (await api(`/api/queue/${t.dataset.qtop}/top`, {})).items;
      if (d) queueItems = (await api(`/api/queue/${d.dataset.qdel}`, undefined, 'DELETE')).items;
      if (cl) queueItems = (await api('/api/queue/clear', {})).items;
    } catch (err) { toast(err.message); }
    drawQueue();
  });
  vol.bind();

  const s = await getStatus().catch(() => null);
  if (s?.piDevice) piName = s.piDevice;
  const missing = s?.spotify?.missingScopes || [];
  if (!s?.spotify?.connected || missing.some(x => PLAYBACK_SCOPES.includes(x))) return { needsLogin: true };
  ready = true;
  getToken().catch(() => {});
  loadQueue();
  setInterval(() => { if (!document.hidden) loadQueue(); }, 20000);
  loadSdk();
  poll();
  clearInterval(pollTimer); clearInterval(tickTimer);
  // While the phone is locked, keep polling only when its media controls are showing
  // (every 5 s), so the lock screen shows the right song.
  let hiddenTick = 0;
  pollTimer = setInterval(() => { if (!document.hidden) poll(); else if (media.active() && ++hiddenTick % 2 === 0) poll(); }, 2500);
  tickTimer = setInterval(() => { if (now?.is_playing && !document.hidden) render(); }, 500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(); if (sdk && !localId) sdk.connect(); } });
  return { needsLogin: false };
}