// Local UI and Web Playback SDK. The Hub reconciles durable changes with Spotify.
// Older app shells can still use the direct Spotify controls during an update.
import { $, esc, mmss, icon, toast, store, getStatus, api, prefs } from './util.js';

import { outbox } from './sync.js';
import { androidPhone, phones, matchPhone, preferredOutput, resolveHost, switchOutput } from './output.js';

const PLAYBACK_SCOPES = ['user-modify-playback-state', 'user-read-playback-state', 'streaming'];
let token = store.get('echo.token');
let sdk = null, localId = null, sdkWaiters = [];
let now = null, nowAt = 0;          // last answer of GET /me/player, and when it came
let pending = null;                 // what was tapped, shown until Spotify confirms it
let pollTimer = null, tickTimer = null;
let ready = false;
const listeners = [];
let host = store.get('lyra.host'), switching = false;
let sync = null, badgeTimer, pollNumber = 0;
const draft = () => sync?.data.view || {};
const changing = () => Boolean(draft().playback);
function route(role) {
  return role === 'host' ? {role,host:host?.id,receiver:host?.receiver}
    : {role,android:androidPhone(),phone:phone?.id,browser:localId};
}
function submit(op, view = {}) {
  pollNumber++;
  sync.add(op, {playback:true,...view});
  if (op.body) {
    for (const row of document.querySelectorAll('[data-uri]')) row.classList.toggle('now',row.dataset.uri === op.uri);
  }
}
function syncChanged(data, result) {
  const badge = $('sync-state');
  if (data.view.song) pending = data.view.song;
  clearTimeout(badgeTimer);
  badge.classList.remove('hidden');
  badge.dataset.phase = data.error ? 'error' : data.waiting ? 'waiting' : 'done';
  badge.disabled = !data.error;
  badge.textContent = data.error ? data.error + ' · Retry' : !data.waiting ? '✓ Applied'
    : data.ops.length ? data.volatile ? 'Sending · keep open' : 'Saved here · sending…'
    : data.offline ? 'Hub accepted · checking…' : 'Hub accepted · applying…';
  if (!data.waiting) badgeTimer = setTimeout(() => badge.classList.add('hidden'),1800);
  if (result) {
    if (result.phone && androidPhone() && !phone) rememberPhone(result.phone);
    if (result.items && JSON.stringify(result.items) !== JSON.stringify(queueItems)) {
      queueItems = result.items;
      store.set('lyra.queue',queueItems);
      drawQueue();
    }
    if (!data.waiting) {
      pending = null;
      if (result.snapshot && result.rev !== lastSnapshot && result.playbackRev === result.rev) {
        now = result.snapshot;
        nowAt = Date.now();
        lastSnapshot = result.rev;
      }
      pollNumber++;
      setTimeout(poll, 300);
    }
  }
  render();
}
let lastSnapshot = -1;
function startSync() {
  if (sync || !$('sync-state')) return;
  sync = outbox(store, syncChanged);
  const data = sync.data;
  $('sync-state').onclick = () => {
    if (!data.error) return;
    data.error = null;
    if (data.ops.length) {
      if (host) for (const op of data.ops) if (op.role === 'host') Object.assign(op,route('host'));
      sync.wake();
    }
    else sync.add({role:'active',retry:true});
  };
  if (data.waiting) {
    pending = data.view.song || null;
    syncChanged(data);
    sync.wake();
  }
  window.addEventListener('online', sync.wake);
  window.addEventListener('pagehide', sync.wake);
  document.addEventListener('visibilitychange',sync.wake);
}
async function refreshHost() {
  const status = await getStatus(true);
  host = status.playbackHost;
  if (host) store.set('lyra.host',host);
  renderDevice();
  return host;
}

export const onState = fn => listeners.push(fn);
export const current = () => now;
export const selectedUri = () => pending?.uri;
export const hasPendingLikes = () => draft().likes;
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
    sdk = new window.Spotify.Player({ name: 'Lyra', getOAuthToken: cb => getToken().then(cb).catch(() => {}), volume: 0.8 });
    sdk.addListener('ready', ({ device_id }) => { localId = device_id;
      if (sync && draft().role === 'local') submit(route('local'));
      sdkWaiters.splice(0).forEach(f => f()); renderDevice(); });
    sdk.addListener('not_ready', ({ device_id }) => {
      // Spotify dropped this phone's player (sleep, network change). Reconnect it, and if it
      // was playing, carry on where it was.
      if (localId !== device_id) return;
      localId = null;
      renderDevice();
      if (out() === 'local' && recentlyLocal()) poll();
    });
    sdk.addListener('autoplay_failed', () => toast('Tap play once: the browser held the sound back'));
    sdk.addListener('player_state_changed', () => setTimeout(poll, 200));
    for (const ev of ['initialization_error', 'authentication_error', 'account_error', 'playback_error']) sdk.addListener(ev, ({ message }) => console.warn(ev, message));
    sdk.connect();
  };
  const s = document.createElement('script');
  s.src = 'https://sdk.scdn.co/spotify-player.js';
  document.head.appendChild(s);
}
const waitLocal = ms => localId ? Promise.resolve(localId) : new Promise(res => { const t = setTimeout(() => res(null), ms); sdkWaiters.push(() => { clearTimeout(t); res(localId); }); });
const activate = () => { try { sdk?.activateElement?.(); } catch { /* not needed everywhere */ } media.arm(); };

/* ---------- playback output ---------- */
const out = () => preferredOutput(store);
let playingId = null, lastLocalPlay = 0, userPaused = false, healing = null, lastHeal = 0;
const recentlyLocal = () => playingId && !userPaused && Date.now() - lastLocalPlay < 120e3;

async function devicesNow() {
  const { devices = [] } = await sp('GET', '/me/player/devices') || {};
  return devices;
}

// This phone's player, known to Spotify right now. force: reconnect even if it looks fine.
async function ensureLocal(force = false) {
  if (!sdk) { loadSdk(); const id = await waitLocal(10000); if (id && !force) return id; }
  if (!sdk) return null;
  if (!force && localId) {
    try { if ((await devicesNow()).some(d => d.id === localId)) return localId; } catch (e) { if (e.status === 401) throw e; return localId; }
  }
  localId = null;
  try { await sdk.disconnect(); } catch { /* already gone */ }
  await new Promise(r => setTimeout(r, 300));
  try { await sdk.connect(); } catch { /* reported by its events */ }
  return waitLocal(10000);
}

// A network change or an empty playback response alone doesn't mean the SDK
// disconnected. Only replace a missing player, and only resume our own session.
function heal() {
  if (healing || Date.now() - lastHeal < 15000) return;
  const lost = playingId;
  const canResume = () => !changing() && recentlyLocal() && playingId === lost && !pending && !switching && out() === 'local';
  healing = (async () => {
    try {
      if (localId === lost) {
        const devices = await devicesNow();
        if (devices.some(d => d.id === lost) || !canResume()) return;
      }
      lastHeal = Date.now();
      const id = localId && localId !== lost ? localId : await ensureLocal(true);
      if (!id || !canResume()) return;
      // The user may have moved playback while the SDK was reconnecting.
      const state = await sp('GET', '/me/player?additional_types=episode');
      if (!canResume() || localId !== id) return;
      if (state?.device && (state.device.id !== lost || !state.is_playing)) return;
      await sp('PUT', '/me/player', { device_ids: [id], play: true });
      setTimeout(poll, 800);
      setTimeout(poll, 2500);
    } catch { /* Retry on a later poll when connectivity returns. */ }
    finally { healing = null; }
  })();
}

const phoneKey = 'lyra.phone';
let phone = androidPhone() ? store.get(phoneKey) : null;
const native = id => Boolean(id && id === phone?.id);
const onPhone = id => Boolean(id && (id === localId || native(id)));

export function savedPhone() { return phone; }
export function rememberPhone(device) {
  phone = device ? { id: device.id, name: device.name } : null;
  store.set(phoneKey, phone);
  renderDevice();
}
export async function availablePhones() {
  return phones(await devicesNow(), localId, host?.receiver);
}

async function browserDevice() {
  const id = await ensureLocal();
  if (!id) throw new Error('This device could not start its player. Reload Lyra and try again.');
  return id;
}

async function chooseDevice(role = out()) {
  if (role === 'host') {
    return resolveHost(await refreshHost(), devicesNow, h => api('/api/host/speaker', { id: h.id, receiver: h.receiver }));
  }
  if (androidPhone()) {
    const list = await availablePhones().catch(() => []);
    const match = matchPhone(list, phone);
    if (match) {
      rememberPhone(match);
      return match.id;
    }
    if (!phone && list.length > 1) toast('Using browser. Choose your phone in Settings → Player.', 5000);
  }
  return browserDevice();
}

// Retry only explicit device failures. A timeout may already have started playback.
async function withPhoneFallback(id, command) {
  try { await command(id); }
  catch (e) {
    if (!native(id) || !(e.status === 404 || (e.status === 403 && /device|restricted/i.test(e.message)))) throw e;
    id = await browserDevice();
    await command(id);
  }
  if (native(id)) {
    playingId = null;
    media.release();
  }
  return id;
}

function selectedOutput() {
  if (draft().role) return draft().role;
  if (onPhone(now?.device?.id)) return 'local';
  if (host && now?.device?.name === host.receiver) return 'host';
  if (now?.device) return 'other';
  return out();
}

export async function toggleOut() {
  if (switching) return;
  activate();
  if (sync) {
    const role = selectedOutput() === 'host' ? 'local' : 'host';
    store.set('echo.out',role);
    playingId = null;
    submit(route(role), {role, volume:null});
    return;
  }
  switching = true;
  try {
    const role = selectedOutput() === 'host' ? 'local' : 'host';
    await switchOutput(role, chooseDevice, async id => {
      const state = await sp('GET', '/me/player?additional_types=episode');
      if (state?.device) {
        id = await withPhoneFallback(id, target => sp('PUT', '/me/player', { device_ids: [target], play: Boolean(state.is_playing) }));
        nowAt = Date.now();
        now = { ...state, device: { id, name: role === 'host' ? host.receiver : native(id) ? phone.name : 'Lyra' } };
      } else now = null;
    }, store);
    playingId = role === 'local' && now?.is_playing && now.device.id === localId ? now.device.id : null;
    if (playingId) { lastLocalPlay = Date.now(); userPaused = false; }
    renderDevice();
    toast(`Playback output: ${role === 'host' ? host.label : localLabel()}`);
    setTimeout(poll, 600);
  } catch (e) { toast(e.message, 5000); }
  finally { switching = false; }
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
  if (sync) {
    sync.add({like:it.uri,liked:on,meta},{likes:true});
    onLikedChange(it.uri,on,meta);
    return;
  }
  try {
    await api('/api/like', { uri: it.uri, liked: on, meta });
    toast(on ? 'Added to Liked Songs' : 'Removed from Liked Songs');
    onLikedChange(it.uri, on, meta);
  } catch (e) { likedNow.delete(it.uri); render(); toast(e.message); }
}

/* ---------- Lyra's queue (kept on the Pi) ---------- */
let queueItems = store.get('lyra.queue', []);
export async function loadQueue() {
  const seq = sync?.data.seq;
  try {
    const items = (await api('/api/queue')).items;
    if (seq === sync?.data.seq && !sync?.data.ops.some(op => op.queue)) {
      queueItems = items;
      store.set('lyra.queue',items);
    }
  } catch { /* keep the last list */ }
  drawQueue();
  return queueItems;
}
export async function enqueue(item, first = false) {
  if (sync) {
    const queued = {...item,id:-(sync.data.seq+1)};
    if (first) queueItems.unshift(queued); else queueItems.push(queued);
    store.set('lyra.queue',queueItems);
    drawQueue();
    sync.add({queue:'add',item,first});
    toast(first ? 'Plays next' : 'Added to queue');
    return;
  }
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
  if (sync) {
    const role = out();
    userPaused = false;
    playingId = null;
    submit({...route(role),body,uri:meta.uri || body.offset?.uri || body.uris?.[0],shuffle,fallback},
      {song:pending,role,playing:true,shuffle,seek:null});
    return;
  }
  render();
  openMini();
  try {
    userPaused = false;
    const id = await chooseDevice();
    await withPhoneFallback(id, async target => {
      await sp('PUT', `/me/player/shuffle?state=${shuffle}&device_id=${target}`).catch(() => {});
      try { await send(target, body); }
      catch (e) {
        if (!fallback || ![400, 403, 404].includes(e.status) || (native(target) && e.status === 404)) throw e;
        await send(target, fallback);
      }
    });
  } catch (e) { pending = null; render(); toast(e.message); }
}

async function send(id, body) {
  try { await sp('PUT', `/me/player/play?device_id=${id}`, body); }
  catch (e) {
    if (e.status !== 404 || native(id)) throw e;
    if (id === localId || out() === 'local') {
      const fresh = await ensureLocal(true);
      if (!fresh) throw new Error('This phone\'s player didn\'t come back. Reload Lyra and try again.');
      await sp('PUT', `/me/player/play?device_id=${fresh}`, body);
      setTimeout(poll, 400); setTimeout(poll, 1500);
      return;
    }
    await sp('PUT', '/me/player', { device_ids: [id], play: false });
    await new Promise(r => setTimeout(r, 700));
    await sp('PUT', `/me/player/play?device_id=${id}`, body);
  }
  setTimeout(poll, 400); setTimeout(poll, 1500);
}

export function livePos() {
  if (!now) return 0;
  return Math.min(now.item?.duration_ms || Infinity, now.progress_ms + (now.is_playing ? Date.now() - nowAt : 0));
}

export async function control(action) {
  activate();
  try {
    const pos = draft().seek ?? pending?.positionMs ?? (pending ? 0 : livePos());
    if (sync && (action === 'next' || action === 'prev')) {
      if (action === 'prev' && pos > 5000) return seek(0);
      submit({role:'active',skip:action === 'next' ? 'next' : 'previous'});
      return;
    }
    if (sync && ['toggle','pause','play','shuffle','fwd','back'].includes(action)) {
      if (action === 'shuffle') {
        const shuffle = !(draft().shuffle ?? now?.shuffle_state);
        submit({role:'active',shuffle},{shuffle});
      } else if (action === 'back' || action === 'fwd') {
        seek(Math.max(0,Math.round(pos+(action === 'back' ? -15000 : 15000))));
      } else {
        const playing = action === 'toggle' ? !(draft().playing ?? now?.is_playing) : action === 'play';
        userPaused = !playing;
        const role = selectedOutput();
        submit({...(role === 'other' ? {role:'active'} : route(role)),playing},{playing});
      }
      return;
    }
    if (action === 'play' || action === 'pause') action = (action === 'play') === Boolean(now?.is_playing) ? 'none' : 'toggle';
    if (action === 'toggle') {
      if (now?.is_playing) { userPaused = true; now.is_playing = false; render(); await sp('PUT', '/me/player/pause'); }
      else {
        userPaused = false;
        if (now) { now.is_playing = true; nowAt = Date.now(); render(); }
        if (androidPhone() && selectedOutput() === 'local') {
          const id = await chooseDevice('local');
          await withPhoneFallback(id, target => sp('PUT', '/me/player', { device_ids: [target], play: true }));
        } else try { await sp('PUT', '/me/player/play'); }
        catch (e) {
          // Nothing active any more (this phone's player was dropped): bring it back here.
          if (e.status !== 404 || out() !== 'local') throw e;
          const id = await ensureLocal(true);
          if (!id) throw e;
          await sp('PUT', '/me/player', { device_ids: [id], play: true });
        }
      }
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

export async function pauseIfLocal() {
  if (sync && selectedOutput() === 'local' && (draft().playing ?? now?.is_playing)) return control('pause');
  if (now?.is_playing && onPhone(now.device?.id)) { userPaused = true; try { await sp('PUT', '/me/player/pause'); } catch { /* ignore */ } }
}

export async function poll() {
  if (!ready || changing()) return;
  const number = ++pollNumber;
  try {
    const s = await sp('GET', '/me/player?additional_types=episode');
    if (number !== pollNumber || changing()) return;
    now = s; nowAt = Date.now();
    if (s?.device && localId && s.device.id === localId && s.is_playing) {
      playingId = localId;
      lastLocalPlay = nowAt;
    } else if (s?.device && (s.device.id !== playingId || !s.is_playing)) {
      // A pause or a transfer (even to another browser called Lyra) ends recovery.
      playingId = null;
      userPaused = false;
    }
    if (out() === 'local' && recentlyLocal() && !pending && !switching &&
        (!s?.device || playingId !== localId)) heal();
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
  if (v && draft().playing != null) v.playing = draft().playing;
  if (v && draft().seek != null) v.pos = draft().seek;
  if (!v) { renderDevice(); $('mini').classList.add('hidden'); document.querySelectorAll('.screen').forEach(s => s.classList.remove('with-mini')); vol.draw(); return; }
  openMini();
  const mini = $('mini');
  mini.querySelector('.art').style.backgroundImage = v.image ? `url("${v.image}")` : '';
  mini.querySelector('.t1').textContent = v.title || '';
  mini.querySelector('.t2').textContent = v.starting ? (sync ? v.sub || 'Applying…' : 'Starting…') : (v.sub || '');
  mini.querySelector('.pp').innerHTML = icon(v.playing ? 'pause' : 'play', true);
  mini.querySelector('.line i').style.width = `${v.ms ? Math.min(100, (v.pos / v.ms) * 100) : 0}%`;
  $('sheet-cover').style.backgroundImage = v.image ? `url("${v.image}")` : '';
  $('sheet-t1').textContent = v.title || '';
  $('sheet-t2').textContent = v.starting ? (sync ? v.sub || 'Applying…' : 'Starting…') : (v.sub || '');
  $('sheet-play').innerHTML = icon(v.playing ? 'pause' : 'play', true);
  wave.set(v.ms ? v.pos / v.ms : 0, v.playing && !isSpoken());
  $('sheet-pos').textContent = mmss(v.pos);
  $('sheet-dur').textContent = mmss(v.ms);
  const spoken = isSpoken();
  $('sheet-back').classList.toggle('hidden', !spoken);
  $('sheet-fwd').classList.toggle('hidden', !spoken);
  $('sheet-shuffle').classList.toggle('hidden', !prefs().shuffleButton);
  $('sheet-shuffle').classList.toggle('on', Boolean(draft().shuffle ?? now?.shuffle_state));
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
   another speaker (the Pi), Lyra plays a silent loop on the phone, so the phone shows the
   song, its cover and the speaker's name with play/pause, previous, next and a seek bar,
   and sends those taps back to Spotify. It starts with your first tap in Lyra (browsers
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
  const remote = () => Boolean(now?.device && !onPhone(now.device.id));
  function handlers() {
    if (!ms) return;
    const on = (a, fn) => { try { ms.setActionHandler(a, fn); } catch { /* not supported here */ } };
    on('play', () => { if (remote()) silent().play().catch(() => {}); control('play'); });
    on('pause', () => control('pause'));
    on('previoustrack', () => control('prev'));
    on('nexttrack', () => control('next'));
    on('seekto', d => seek(Math.round(d.seekTime * 1000)));
  }
  function release() {
    if (!ms) return;
    if (el && !el.paused) el.pause();
    ms.playbackState = 'none';
    lastKey = '';
  }
  function update(v) {
    if (!ms) return;
    if (native(now?.device?.id)) return release();
    if (!v) {
      ms.playbackState = 'none';
      if (el && !el.paused) el.pause();
      return;
    }
    const key = `${v.title}|${v.sub}|${v.image}|${deviceLabel()}`;
    if (key !== lastKey) {
      lastKey = key;
      ms.metadata = new MediaMetadata({ title: v.title || '', artist: v.sub || '', album: deviceLabel() || 'Lyra', artwork: v.image ? [{ src: v.image, sizes: '640x640', type: 'image/jpeg' }] : [{ src: '/icon.svg', sizes: '512x512', type: 'image/svg+xml' }] });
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
    update, release,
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
  const remoteVol = () => draft().role ? draft().role === 'host' : Boolean(now?.device && !onPhone(now.device.id) && now.device.supports_volume !== false);
  const value = () => draft().volume ?? target ?? (draft().role === 'host' && now?.device?.name !== host?.receiver
    ? store.get('lyra.volume',60) : now?.device?.volume_percent ?? 60);

  function set(v) {
    if (!remoteVol()) return;
    v = Math.max(0, Math.min(100, Math.round(v)));
    if (sync && selectedOutput() === 'host') {
      if (draft().volume !== v) {
        store.set('lyra.volume',v);
        submit({...route('host'),volume:v},{role:'host',volume:v});
      }
      return;
    }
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
    const v = value(), busy = draft().volume != null || (target != null && state !== 'failed');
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
    const railOn = on && (draft().role === 'host' || !mini.classList.contains('hidden')) && mini.style.display !== 'none';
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
  if (sync) return submit({role:'active',seek:to},{seek:to});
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
        await seek(to);
      };
      c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    },
  };
})();
function localLabel() {
  if (draft().role === 'local' || !androidPhone() || !now?.device) return 'This device';
  return native(now.device.id) ? 'Spotify app' : 'Browser';
}
function deviceLabel() {
  const d = now?.device;
  if (!d) return null;
  return onPhone(d.id) ? localLabel() : d.name;
}
export function renderDevice() {
  // The button shows where it plays (or will play); a tap moves it to the other one.
  const selected = selectedOutput();
  const remote = selected === 'host';
  const active = selected === 'other' ? now.device.name : remote ? host?.label || 'Hub' : localLabel();
  const label = host?.label || 'Lyra host';
  for (const el of document.querySelectorAll('[data-out]')) {
    el.innerHTML = `${icon(remote ? 'pi' : 'phone', false, 16)}<span>${esc(active || label)}</span>`;
    el.classList.toggle('on', remote);
    el.title = `Switch to ${remote ? 'This device' : label}`;
    el.setAttribute('aria-label', `${active || label}. ${el.title}`);
  }
}

export function openSheet() { setTimeout(() => wave.kick(), 50); $('sheet').classList.add('open'); $('sheet').setAttribute('aria-hidden', 'false'); history.pushState({ sheet: true }, ''); }
export function closeSheet(fromHistory) {
  if (!$('sheet').classList.contains('open')) return false;
  $('sheet').classList.remove('open'); $('sheet').setAttribute('aria-hidden', 'true');
  if (!fromHistory) history.back();
  return true;
}

/* ---------- start ---------- */
export async function init() {
  $('mini').addEventListener('click', e => { if (e.target.closest('.pp')) control('toggle'); else if (e.target.closest('.lk')) toggleLike(); else openSheet(); });
  $('sheet-like').onclick = toggleLike;
  document.addEventListener('click', e => { if (e.target.closest('[data-out]')) toggleOut(); });
  $('sheet-close').onclick = () => closeSheet();
  $('sheet-list').onclick = () => { const uri = now?.context?.uri; closeSheet(); if (uri && contextOpener) contextOpener(uri); };
  $('sheet-play').onclick = () => control('toggle');
  $('sheet-next').onclick = () => control('next');
  $('sheet-prev').onclick = () => control('prev');
  $('sheet-back').onclick = () => control('back');
  $('sheet-fwd').onclick = () => control('fwd');
  $('sheet-shuffle').onclick = () => control('shuffle');
  wave.bind();
  $('sheet-queue').onclick = openQueue;
  $('queue-close').onclick = () => $('queue').classList.add('hidden');
  $('queue').addEventListener('click', async e => {
    if (e.target === $('queue')) return $('queue').classList.add('hidden');
    const t = e.target.closest('[data-qtop]'), d = e.target.closest('[data-qdel]'), cl = e.target.closest('[data-qclear]');
    if (sync && (t || d || cl)) {
      const id = Number(t?.dataset.qtop || d?.dataset.qdel || 0);
      const item = queueItems.find(q => q.id === id);
      queueItems = cl ? [] : queueItems.filter(q => q.id !== id);
      if (t && item) queueItems.unshift(item);
      store.set('lyra.queue',queueItems);
      drawQueue();
      sync.add({queue:cl?'clear':t?'top':'remove',id});
      return;
    }
    try {
      if (t) queueItems = (await api(`/api/queue/${t.dataset.qtop}/top`, {})).items;
      if (d) queueItems = (await api(`/api/queue/${d.dataset.qdel}`, undefined, 'DELETE')).items;
      if (cl) queueItems = (await api('/api/queue/clear', {})).items;
    } catch (err) { toast(err.message); }
    drawQueue();
  });
  vol.bind();
  if (document.body?.hasAttribute?.('data-player-sync')) startSync();
  drawQueue();

  const s = await getStatus().catch(() => null);
  host = s?.playbackHost || host;
  if (host) store.set('lyra.host',host);
  if (s?.spotify?.user?.id) store.set('lyra.user',s.spotify.user.id);
  if (s?.playerSync) startSync();
  if (sync && host && sync.data.ops.some(op => op.role === 'host' && !op.host)) {
    for (const op of sync.data.ops) if (op.role === 'host' && !op.host) Object.assign(op,route('host'));
    sync.data.error = null;
    sync.wake();
  }
  const updateHost = () => refreshHost().catch(() => {});
  setInterval(() => { if (!document.hidden) updateHost(); }, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) updateHost(); });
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
  // Also while this phone itself plays with the screen off, so a dropped player is noticed.
  pollTimer = setInterval(() => { if (!document.hidden) poll(); else if ((media.active() || (out() === 'local' && recentlyLocal())) && ++hiddenTick % 2 === 0) poll(); }, 2500);
  tickTimer = setInterval(() => { if (now?.is_playing && !document.hidden) render(); }, 500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  window.addEventListener('online', poll);
  renderDevice();
  return { needsLogin: false };
}
