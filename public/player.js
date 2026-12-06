// The player: everything that talks to Spotify's player. The page sends commands straight
// to Spotify (with a short-lived token from the Pi) and can be a speaker itself ("This
// device", Spotify's Web Playback SDK). A tap shows what is starting at once; the command
// goes out as soon as the token and a speaker are ready.
import { $, esc, mmss, icon, toast, store, getStatus } from './util.js';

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
const activate = () => { try { sdk?.activateElement?.(); } catch { /* not needed everywhere */ } };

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
    if (action === 'toggle') {
      if (now?.is_playing) { now.is_playing = false; render(); await sp('PUT', '/me/player/pause'); }
      else { if (now) { now.is_playing = true; nowAt = Date.now(); render(); } await sp('PUT', '/me/player/play'); }
    }
    if (action === 'next') await sp('POST', '/me/player/next');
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
  } catch (e) { if (e.status === 401) ready = false; }
  render();
  listeners.forEach(fn => { try { fn(now); } catch { /* a listener's problem */ } });
}

/* ---------- drawing ---------- */
let seeking = false;
let contextOpener = null;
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
  if (!v) { $('mini').classList.add('hidden'); document.querySelectorAll('.screen').forEach(s => s.classList.remove('with-mini')); return; }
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
  if (!seeking) $('sheet-seek').value = v.ms ? Math.round((v.pos / v.ms) * 1000) : 0;
  $('sheet-pos').textContent = mmss(v.pos);
  $('sheet-dur').textContent = mmss(v.ms);
  $('sheet-shuffle').classList.toggle('on', Boolean(now?.shuffle_state));
  $('sheet-shuffle').style.color = now?.shuffle_state ? 'var(--teal)' : '';
  if (now?.device && document.activeElement !== $('sheet-vol')) $('sheet-vol').value = now.device.volume_percent ?? 60;
  renderDevice();
}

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
}

function openSheet() { $('sheet').classList.add('open'); $('sheet').setAttribute('aria-hidden', 'false'); history.pushState({ sheet: true }, ''); }
export function closeSheet(fromHistory) {
  if (!$('sheet').classList.contains('open')) return false;
  $('sheet').classList.remove('open'); $('sheet').setAttribute('aria-hidden', 'true');
  if (!fromHistory) history.back();
  return true;
}

/* ---------- start ---------- */
export async function init() {
  $('mini').addEventListener('click', e => { if (e.target.closest('.pp')) control('toggle'); else openSheet(); });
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
  $('sheet-seek').oninput = () => { seeking = true; const v = shown(); if (v) $('sheet-pos').textContent = mmss(($('sheet-seek').value / 1000) * v.ms); };
  $('sheet-seek').onchange = async () => {
    const to = Math.round(($('sheet-seek').value / 1000) * (now?.item?.duration_ms || 0));
    seeking = false;
    try { await sp('PUT', `/me/player/seek?position_ms=${to}`); if (now) { now.progress_ms = to; nowAt = Date.now(); } render(); } catch (e) { toast(e.message); }
  };
  let volTimer;
  $('sheet-vol').oninput = () => { clearTimeout(volTimer); volTimer = setTimeout(() => sp('PUT', `/me/player/volume?volume_percent=${$('sheet-vol').value}`).catch(e => toast(e.message)), 200); };

  const s = await getStatus().catch(() => null);
  const missing = s?.spotify?.missingScopes || [];
  if (!s?.spotify?.connected || missing.some(x => PLAYBACK_SCOPES.includes(x))) return { needsLogin: true };
  ready = true;
  getToken().catch(() => {});
  loadSdk();
  poll();
  clearInterval(pollTimer); clearInterval(tickTimer);
  pollTimer = setInterval(() => { if (!document.hidden) poll(); }, 2500);
  tickTimer = setInterval(() => { if (now?.is_playing && !document.hidden) render(); }, 500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(); if (sdk && !localId) sdk.connect(); } });
  return { needsLogin: false };
}