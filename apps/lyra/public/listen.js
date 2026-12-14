// Music and Hörspiele & Podcasts: two tabs drawn from the library stored on this phone (and
// on the Pi), so they show at once; updates from the Pi are merged in when they come.
// On a song: swipe right adds it to the queue, swipe left plays it next.
import { $, esc, mmss, icon, api, toast, store, prefs, savePrefs, loadPrefs, logo } from './util.js';
import * as player from './player.js';

let lib = store.get('echo.lib');      // { version, lists, tracks, hs: { series, albums, parts } }
const stacks = { music: [{ type: 'home', id: 'liked' }], audio: [{ type: 'home' }] };
let needsLogin = false, editing = false, active = 'music';
const PAGE = 150;
const RAIN_URI = 'spotify:playlist:37i9dQZF1DX8ymr6UES7vc';
const screen = tab => $(tab === 'music' ? 'screen-music' : 'screen-audio');

/* ---------- the library ---------- */
// The previous localStorage fallback discarded every track while keeping
// the version, so even the next refresh could return "same" forever.
let cacheDb;
function openCache() {
  return cacheDb ||= new Promise((resolve,reject) => {
    const req = indexedDB.open('lyra-library',1);
    req.onupgradeneeded = () => req.result.createObjectStore('library');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function cacheLibrary(value) {
  try {
    const db = await openCache();
    const tx = db.transaction('library','readwrite');
    tx.objectStore('library').put(value,'current');
    tx.oncomplete = () => {
      if (lib === value) store.set('echo.lib',{lists:value.lists, tracks:{}, hs:{series:value.hs?.series}});
    };
    tx.onabort = () => store.set('echo.lib',value);
  } catch { store.set('echo.lib',value); }
}
async function restoreLibrary() {
  try {
    const db = await openCache();
    const req = db.transaction('library').objectStore('library').get('current');
    const saved = await new Promise((resolve,reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!saved || lib?.version) return;
    lib = saved;
    render('music'); render('audio');
  } catch { /* localStorage fallback */ }
}
if (lib?.lists?.length && !Object.keys(lib.tracks || {}).length) lib.version = null;
let libraryRequest = 0;
async function syncLib() {
  const request = ++libraryRequest;
  try {
    const r = await api(`/api/lib?v=${encodeURIComponent(lib?.version || '')}`);
    if (request !== libraryRequest) return;
    if (player.hasPendingLikes()) { setTimeout(syncLib,4000); return; }
    if (!r.same) {
      lib = r;
      cacheLibrary(lib);
      render('music'); render('audio');
    }
    if (r.refreshing) setTimeout(syncLib, 8000);
  } catch { /* offline: keep what is stored */ }
}
const tracksOf = id => lib?.tracks?.[id] || null;
const albumById = id => lib?.hs?.albums?.find(a => a.id === id);
const partsOf = id => lib?.hs?.parts?.[id] || [];
const DEFAULT_SERIES = [
  { key: 'originale', group: 'Sherlock Holmes', name: 'Die Originale', unit: 'Fall', order: 'asc' },
  { key: 'neue', group: 'Sherlock Holmes', name: 'Die neuen Fälle', unit: 'Fall', order: 'asc' },
  { key: 'ddf', group: 'Die drei ???', name: 'Die drei ???', unit: 'Folge', order: 'desc' },
];
const seriesList = () => lib?.hs?.series?.length ? lib.hs.series : DEFAULT_SERIES;
const seriesOf = key => seriesList().find(s => s.key === key) || { key, name: key, group: key, unit: 'Fall', order: 'asc' };
const seriesName = key => seriesOf(key).name;
const unitOf = a => seriesOf(a.series).unit || 'Fall';
const caseTitle = a => `${unitOf(a)} ${a.fall}: ${a.title}`;
const seriesLine = a => { const s = seriesOf(a.series); return s.group && s.group !== s.name ? `${s.group} · ${s.name}` : s.name; };
const listMeta = id => (lib?.lists || []).find(l => l.id === id) || { id, name: 'Playlist', total: 0, kind: 'playlist' };
const listName = l => l.kind === 'discovery' ? 'Discovery' : l.name;
player.setSpokenTest(item => Boolean(item?.album && albumById(item.album.id)));

// Liked Songs, for the heart in the player: a set of the stored list, rebuilt when it changes.
let likedSet = null, likedFrom = null;
player.setLikedSource(uri => {
  const t = tracksOf('liked');
  if (t !== likedFrom) { likedFrom = t; likedSet = new Set((t || []).map(x => x[0])); }
  return Boolean(likedSet?.has(uri));
}, (uri, on, meta) => {
  const t = tracksOf('liked');
  const l = (lib?.lists || []).find(x => x.id === 'liked');
  if (t) {
    const i = t.findIndex(x => x[0] === uri);
    if (on && i < 0) t.unshift([uri, meta.name, meta.artists, meta.album, meta.image, meta.ms]);
    if (!on && i >= 0) t.splice(i, 1);
    likedFrom = null;
    if (l) l.total = Math.max(0, l.total + (on ? 1 : -1));
    cacheLibrary(lib);
    for (const tab of ['music', 'audio']) { const v = stacks[tab].at(-1); if (v.type === 'home' || v.id === 'liked') render(tab); }
  }
  setTimeout(syncLib, 1500);
});

/* ---------- views ---------- */
export function setActive(tab) { active = tab; }
function push(tab, v) { stacks[tab].push(v); history.pushState({ tab }, ''); render(tab); screen(tab).scrollTop = 0; }
// A sideways swipe on a screen: inside a list it goes back (right); on the Music start it moves
// between the two slides first. Returns true when it used the swipe, false to let it switch tabs.
export function step(tab, dir) {
  if (stacks[tab].length > 1) { if (dir < 0) { history.back(); } return true; }
  if (tab === 'music' && !editing) {
    if (dir > 0 && slide === 'liked') { setSlide('lists'); return true; }
    if (dir < 0 && slide === 'lists') { setSlide('liked'); return true; }
  }
  return false;
}
export function setSlide(s) { editing = false; slide = s; store.set('echo.musicSlide', slide); render('music'); screen('music').scrollTop = 0; }
export function back(tab = active) { if (stacks[tab].length > 1) { stacks[tab].pop(); render(tab); return true; } return false; }

export function render(tab) {
  const v = stacks[tab].at(-1);
  const el = screen(tab);
  if (v.type === 'home') el.innerHTML = tab === 'music' ? musicHome(v) : audioHome();
  if (v.type === 'list') el.innerHTML = listView(v);
  if (v.type === 'series') el.innerHTML = seriesView(v);
  if (v.type === 'case') el.innerHTML = caseView(v);
  if (v.type === 'list' || likedHome(tab, v)) fillRows(tab, v);
  markNow();
  player.renderDevice();
}

const top = (title, withBack, extra = '') => `<div class="topbar">${withBack ? `<button class="back" data-act="back">${icon('back')}</button><h2>${esc(title)}</h2>` : `${logo()}<h1>${esc(title)}</h1>`}<div class="tools">${extra}<button class="chip pi" data-out aria-label="Where it plays">${icon('phone', false, 16)}<span>This device</span></button></div></div>`;
const banner = () => needsLogin ? `<div id="banner">To play here, Spotify needs one more permission. <a href="/api/spotify/login">Reconnect Spotify</a></div>` : '';

function listTile(l, big) {
  const s = big ? 48 : 24;
  if (l.kind === 'liked') return `<div class="art tile-liked">${icon('heart', true, s)}</div>`;
  if (l.image) return `<div class="art" style="background-image:url('${esc(l.image)}')"></div>`;
  return `<div class="art ${l.kind === 'discovery' ? 'tile-disc' : ''}">${icon(l.kind === 'discovery' ? 'sparkle' : 'list', false, s)}</div>`;
}

// The Music screen's lists, in your order; hidden ones only while editing.
function orderedMusicLists() {
  const all = (lib?.lists || []).filter(l => l.kind !== 'show');
  const order = prefs().order || [];
  const rank = id => { const i = order.indexOf(id); return i < 0 ? 1000 + all.findIndex(l => l.id === id) : i; };
  return all.sort((a, b) => rank(a.id) - rank(b.id));
}

// The Music tab has two slides: Liked Songs itself (what opens first) and your lists.
// Picked by the pills at the top, not by swiping sideways, since a sideways swipe on a song
// already queues it.
let slide = store.get('echo.musicSlide', 'liked');
const likedHome = (tab, v) => tab === 'music' && v.type === 'home' && slide === 'liked' && !editing;

function musicHome(v) {
  const pills = `<div class="seg slides"><button data-slide="liked" class="${slide === 'liked' && !editing ? 'active' : ''}">${icon('heart', true, 16)} Liked Songs</button><button data-slide="lists" class="${slide === 'lists' || editing ? 'active' : ''}">${icon('list', false, 16)} Playlists</button></div>`;
  if (slide === 'liked' && !editing) {
    const l = listMeta('liked'), t = tracksOf('liked');
    return `${top('Music')}${banner()}<div class="page">${pills}
      <div class="actions"><button class="btn primary" data-act="play-list">${icon('play', true, 18)} Play</button>${prefs().shuffleButton ? `<button class="btn round${v.shuffle ? ' on' : ''}" data-act="shuffle-list" aria-label="Shuffle">${icon('shuffle')}</button>` : ''}<span class="muted small">${l.total || (t ? t.length : 0)} songs</span></div>
      ${t && t.length > 25 ? `<input class="search" data-search placeholder="Search in Liked Songs" value="${esc(v.q || '')}">` : ''}
      <div class="rows">${t ? '' : '<p class="muted small">Your Liked Songs are being loaded from Spotify. This happens once.</p>'}</div><div class="more"></div>
    </div>`;
  }
  const hidden = new Set(prefs().hidden || []);
  const lists = orderedMusicLists();
  const shown = editing ? lists : lists.filter(l => !hidden.has(l.id));
  const meta = l => `${l.kind === 'discovery' ? 'New every morning · ' : ''}${l.total} songs`;
  // Few lists: big covers, two per line. Many: rows.
  const body = !shown.length ? (lists.length ? '<p class="muted small">All lists are hidden.</p>' : '<p class="muted small">Your playlists are being loaded from Spotify. This happens once; after that they show at once.</p>')
    : !editing && shown.length <= 6 ? `<div class="bigtiles">${shown.map(l => `<div class="bigtile" data-list="${esc(l.id)}" role="button">${listTile(l, true)}<div class="t1">${esc(listName(l))}</div><div class="t2">${meta(l)}</div></div>`).join('')}</div>`
    : shown.map((l, i) => `<div class="row${editing && hidden.has(l.id) ? ' faded' : ''}" ${editing ? '' : `data-list="${esc(l.id)}" role="button"`}>${listTile(l)}<div class="txt"><div class="t1">${esc(listName(l))}</div><div class="t2">${meta(l)}</div></div>
      ${editing ? `<button class="btn round sm" data-up="${esc(l.id)}" ${i ? '' : 'disabled'} aria-label="Up">${icon('up')}</button><button class="btn round sm" data-down="${esc(l.id)}" ${i < shown.length - 1 ? '' : 'disabled'} aria-label="Down">${icon('down')}</button><button class="btn round sm" data-eye="${esc(l.id)}" aria-label="Show or hide">${icon(hidden.has(l.id) ? 'eyeoff' : 'eye')}</button>` : ''}</div>`).join('');
  return `${top('Music')}${banner()}<div class="page">${pills}
    ${editing ? '<p class="small muted">Show or hide lists, and move them up or down.</p>' : ''}
    ${body}
    <div class="editlink"><button data-act="edit" class="${editing ? 'btn primary' : 'muted small'}">${editing ? 'Done' : 'Edit lists'}</button></div>
  </div>`;
}

function audioHome() {
  const albums = lib?.hs?.albums || [];
  const shows = (lib?.lists || []).filter(l => l.kind === 'show');
  const cont = albums.filter(a => a.progress && !a.progress.done).sort((a, b) => b.progress.at - a.progress.at).slice(0, 8);
  const counts = key => albums.filter(a => a.series === key).length;
  return `${top('Hörspiele')}${banner()}<div class="page">
    ${cont.length ? `<h3 class="sec">Continue</h3><div class="cards">${cont.map(a => {
      const pct = a.tracks ? Math.round(((a.progress.n || 1) - 1) / a.tracks * 100) : 0;
      return `<div class="card" role="button" data-case="${a.id}"><div class="art" style="background-image:url('${esc(a.image || '')}')"><div class="bar" style="width:${Math.max(4, pct)}%"></div></div><button class="drop" data-clear="${a.id}" aria-label="Forget where I was">${icon('x')}</button><div class="t1">${esc(caseTitle(a))}</div><div class="t2">Part ${a.progress.n || 1} of ${a.tracks}</div></div>`;
    }).join('')}</div>` : ''}
    ${[...new Set(seriesList().map(s => s.group || s.name))].map(g => `<h3 class="sec">${esc(g)}</h3>
      ${seriesList().filter(s => (s.group || s.name) === g).map(s => `<button class="row" data-series="${s.key}"><div class="art tile-hs${s.key === 'ddf' ? ' tile-ddf' : ''}">${s.key === 'ddf' ? '<b>???</b>' : icon('book')}</div><div class="txt"><div class="t1">${esc(s.name)}</div><div class="t2">${counts(s.key) || '…'} ${s.unit === 'Folge' ? 'episodes' : 'cases'}${s.order === 'desc' ? ' · newest first' : ''}</div></div></button>`).join('')}`).join('')}
    <h3 class="sec">Naturgeräusche</h3>
    <button class="row" data-act="rain" aria-label="Regengeräusche abspielen">
      <div class="art tile-disc"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
        <path d="M5 14a4 4 0 0 1 1-8 6 6 0 0 1 11.5 1A3.5 3.5 0 0 1 19 14M8 13l-2 4m7-4-4 8m9-8-3 6"/>
      </svg></div>
      <div class="txt"><div class="t1">Regengeräusche</div><div class="t2">Spotify Playlist</div></div>
      ${icon('play', true, 20)}
    </button>
    <h3 class="sec">Podcasts</h3>
    ${shows.length ? shows.map(l => `<button class="row" data-list="${esc(l.id)}">${listTile(l)}<div class="txt"><div class="t1">${esc(l.name)}</div><div class="t2">${l.total} episodes</div></div></button>`).join('') : '<p class="muted small">Podcasts you follow on Spotify show up here.</p>'}
  </div>`;
}

function listView(v) {
  const l = listMeta(v.id);
  const name = listName(l);
  const show = l.kind === 'show';
  const t = tracksOf(v.id);
  return `${top(name, true)}<div class="page">
    <div class="hero">${listTile(l, true)}<div class="meta"><div class="t1">${esc(name)}</div><div class="t2">${show ? `${l.total} episodes` : `${l.total} songs`}${l.kind === 'discovery' ? ' · new every morning at 6' : ''}</div></div></div>
    <div class="actions"><button class="btn primary" data-act="play-list">${icon('play', true, 18)} Play</button>${prefs().shuffleButton && !show ? `<button class="btn round${v.shuffle ? ' on' : ''}" data-act="shuffle-list" aria-label="Shuffle">${icon('shuffle')}</button>` : ''}</div>
    ${t && t.length > 25 ? `<input class="search" data-search placeholder="Search in ${esc(name)}" value="${esc(v.q || '')}">` : ''}
    ${!show ? '<p class="small muted hint">Swipe a song right to queue it, left to play it next.</p>' : ''}
    <div class="rows">${t ? '' : '<p class="muted small">Loading…</p>'}</div><div class="more"></div>
  </div>`;
}

function fillRows(tab, v, append = false) {
  const t = tracksOf(v.id);
  const el = screen(tab);
  if (!t) return;
  const show = listMeta(v.id).kind === 'show';
  const q = (v.q || '').toLowerCase();
  const idx = t.map((x, i) => i).filter(i => !q || `${t[i][1]} ${t[i][2]}`.toLowerCase().includes(q));
  v.shownUpTo = append ? v.shownUpTo + PAGE : PAGE;
  const html = idx.slice(append ? v.shownUpTo - PAGE : 0, v.shownUpTo).map(i => {
    const [uri, name, artists, , image, ms] = t[i];
    return `<div class="row swipeable" role="button" data-track="${i}" data-uri="${esc(uri)}"><div class="art sm" style="background-image:url('${esc(image || '')}')"></div><div class="txt"><div class="t1">${esc(name)}</div><div class="t2">${esc(show ? (artists ? new Date(artists).toLocaleDateString('de-DE') : '') : artists || '')}</div></div><span class="end">${mmss(ms)}</span></div>`;
  }).join('');
  const rows = el.querySelector('.rows');
  if (!rows) return;
  if (append) rows.insertAdjacentHTML('beforeend', html); else rows.innerHTML = html || '<p class="muted small">Nothing found.</p>';
  el.querySelector('.more').innerHTML = v.shownUpTo < idx.length ? `<button class="btn" data-act="more" style="width:100%;margin-top:8px">Show more (${idx.length - v.shownUpTo})</button>` : '';
  markNow();
}

function seriesView(v) {
  const desc = seriesOf(v.key).order === 'desc';
  const albums = (lib?.hs?.albums || []).filter(a => a.series === v.key).sort((a, b) => desc ? b.fall - a.fall : a.fall - b.fall);
  const q = (v.q || '').toLowerCase().trim();
  const num = q.match(/[0-9]+/)?.[0];
  const text = q.split(/\s+/).filter(w => w && w !== 'fall' && w !== 'folge' && !/^[0-9]+$/.test(w)).join(' ');
  const shown = albums.filter(a => (!num || String(a.fall) === num) && (!text || a.title.toLowerCase().includes(text)));
  return `${top(seriesName(v.key), true)}<div class="page">
    <input class="search" data-search placeholder="Title or ${seriesOf(v.key).unit === 'Folge' ? 'episode' : 'case'} number" value="${esc(v.q || '')}">
    ${shown.map(caseRow).join('') || '<p class="muted small">Nothing found.</p>'}
  </div>`;
}

function caseRow(a) {
  const p = a.progress;
  const note = !p ? `${a.tracks || '?'} parts` : p.done ? '<span class="done-note">Heard</span>' : `<span class="progress-note">Part ${p.n || 1} of ${a.tracks} · ${mmss(p.positionMs)}</span>`;
  return `<button class="row" data-case="${a.id}"><div class="art" style="background-image:url('${esc(a.image || '')}')"></div><div class="txt"><div class="t1">${esc(caseTitle(a))}</div><div class="t2">${note}</div></div></button>`;
}

function caseView(v) {
  const a = albumById(v.id);
  if (!a) return `${top('Case', true)}<div class="page"><p class="muted">Not found.</p></div>`;
  const p = a.progress && !a.progress.done ? a.progress : null;
  const playingHere = player.current()?.item?.album?.id === a.id && player.current()?.is_playing;
  return `${top(`${unitOf(a)} ${a.fall}`, true)}<div class="page">
    <div class="hero"><div class="art" style="background-image:url('${esc(a.image || '')}')"></div><div class="meta"><div class="t1">${esc(a.title)}</div><div class="t2">${esc(seriesLine(a))} · ${a.tracks} parts</div></div></div>
    <div class="actions">
      ${playingHere ? `<button class="btn primary" data-act="open-player">${icon('pause', true, 18)} Playing</button>`
        : p ? `<button class="btn primary" data-act="continue">${icon('play', true, 18)} Continue · Part ${p.n || 1}, ${mmss(p.positionMs)}</button><button class="btn" data-act="from-start">From the start</button>`
        : `<button class="btn primary" data-act="from-start">${icon('play', true, 18)} Play</button>`}
    </div>
    ${a.progress ? `<div class="actions"><button class="btn small" data-clear="${a.id}">${icon('x', false, 16)} ${a.progress.done ? 'Mark as not heard' : 'Forget where I was'}</button></div>` : ''}
    ${partsOf(a.id).map(([n, uri, ms]) => `<button class="row" data-part="${n}" data-uri="${esc(uri)}"><div class="art sm" style="font-weight:700;color:var(--muted)">${n}</div><div class="txt"><div class="t1">Part ${n}</div></div><span class="end">${p && p.n === n ? `<span class="progress-note">${mmss(p.positionMs)} / </span>` : ''}${mmss(ms)}</span></button>`).join('')}
  </div>`;
}

/* ---------- playing ---------- */
function playList(v, i = 0, shuffle = false) {
  const l = listMeta(v.id);
  const t = tracksOf(v.id) || [];
  if (!t.length && (l.kind === 'liked' || l.kind === 'show')) return toast('Waiting for tracks from the Hub.');
  const start = shuffle && t.length ? Math.floor(Math.random() * t.length) : i;
  const s = t[start] || [];
  const meta = { uri:s[0], title: s[1] || l.name, sub: l.kind === 'show' ? l.name : s[2] || '', image: s[4], ms: s[5], context: l.name, spoken: l.kind === 'show' };
  if (l.kind === 'show') return player.play({ context_uri: `spotify:show:${l.id.slice(5)}`, offset: { uri: s[0] } }, meta, { shuffle: false, fallback: { uris: [s[0]] } });
  if (l.kind === 'liked') {
    const fallback = { uris: t.slice(start, start + 300).map(x => x[0]) };
    const id = store.get('lyra.user');
    return player.play(id ? { context_uri: `spotify:user:${id}:collection`, offset: { position: start } } : fallback, meta, { shuffle, fallback });
  }
  return player.play({ context_uri: `spotify:playlist:${l.id}`, offset: { position: start } }, meta, { shuffle });
}

function playCase(a, fromStart, partN) {
  const parts = partsOf(a.id);
  const p = !fromStart && !partN && a.progress && !a.progress.done ? a.progress : null;
  const n = partN || p?.n || 1;
  const part = parts.find(x => x[0] === n);
  const body = { context_uri: `spotify:album:${a.id}`, offset: part ? { uri: part[1] } : { position: n - 1 }, position_ms: p ? p.positionMs : 0 };
  player.play(body, { title: caseTitle(a), sub: `Part ${n} of ${a.tracks}`, image: a.image, ms: part?.[2], positionMs: body.position_ms, context: seriesName(a.series), spoken: true }, { shuffle: false });
}

function queueItem(tab, row) {
  const v = stacks[tab].at(-1);
  if (v.type === 'list' || likedHome(tab, v)) {
    const t = tracksOf(v.id)?.[Number(row.dataset.track)];
    if (t) return { uri: t[0], name: t[1], artists: listMeta(v.id).kind === 'show' ? listMeta(v.id).name : t[2], image: t[4], ms: t[5] };
  }
  if (v.type === 'case') {
    const a = albumById(v.id); const n = Number(row.dataset.part);
    return { uri: row.dataset.uri, name: caseTitle(a), artists: `Part ${n}`, image: a.image };
  }
  return null;
}

// Where you are in a case: saved every 10 s while it plays (the Pi saves too).
let lastSave = 0;
player.onState(s => {
  markNow();
  const it = s?.item;
  if (!s?.is_playing || !it?.album || !albumById(it.album.id) || Date.now() - lastSave < 10000) return;
  lastSave = Date.now();
  const a = albumById(it.album.id);
  a.progress = { trackUri: it.uri, n: it.track_number, positionMs: player.livePos(), done: false, at: Date.now() };
  api('/api/hs/progress', { albumId: it.album.id, trackUri: it.uri, positionMs: player.livePos() }).catch(() => {});
  cacheLibrary(lib);
});

function markNow() {
  const state = player.current();
  const uri = player.selectedUri() || state?.item?.uri;
  document.querySelector('[data-act="rain"]')?.classList.toggle('now', state?.context?.uri === RAIN_URI);
  for (const el of document.querySelectorAll('[data-uri]')) el.classList.toggle('now', el.dataset.uri === uri);
}

// Forget where you were in a case: it then starts from the beginning and leaves Continue.
async function clearProgress(id) {
  const a = albumById(id);
  if (!a?.progress || !confirm(`Forget where you were in ${caseTitle(a)}?`)) return;
  try {
    await api(`/api/hs/progress/${encodeURIComponent(id)}`, undefined, 'DELETE');
    a.progress = null;
    cacheLibrary(lib);
    render('audio');
    toast('Progress cleared');
  } catch (e) { toast(e.message); }
}

/* ---------- swipe a song: right = queue, left = play next ---------- */
function swipeRows(tab) {
  const el = screen(tab);
  let row = null, x0 = 0, y0 = 0, dx = 0, mode = null;
  el.addEventListener('pointerdown', e => {
    row = e.target.closest('.row[data-uri]');
    if (!row) return;
    x0 = e.clientX; y0 = e.clientY; dx = 0; mode = null;
  });
  el.addEventListener('pointermove', e => {
    if (!row) return;
    const mx = e.clientX - x0, my = e.clientY - y0;
    if (!mode) { if (Math.abs(mx) > 12 && Math.abs(mx) > Math.abs(my) * 1.4) { mode = 'swipe'; row.setPointerCapture(e.pointerId); } else if (Math.abs(my) > 10) { row = null; return; } }
    if (mode !== 'swipe') return;
    dx = Math.max(-120, Math.min(120, mx));
    row.style.transform = `translateX(${dx}px)`;
    row.dataset.swipe = dx > 70 ? 'queue' : dx < -70 ? 'next' : '';
  });
  const end = () => {
    if (!row) return;
    const r = row; row = null;
    if (mode === 'swipe') {
      r.dataset.swiped = '1';
      setTimeout(() => delete r.dataset.swiped, 50);
      const item = queueItem(tab, r);
      if (item && dx > 70) player.enqueue(item, false);
      if (item && dx < -70) player.enqueue(item, true);
      r.style.transition = 'transform .2s'; r.style.transform = '';
      setTimeout(() => { r.style.transition = ''; r.dataset.swipe = ''; }, 220);
    }
  };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
}

/* ---------- events ---------- */
function bind(tab) {
  const el = screen(tab);
  swipeRows(tab);
  el.addEventListener('click', async e => {
    const b = e.target.closest('button, [role=button]');
    if (!b || b.dataset.swiped) return;
    const v = stacks[tab].at(-1);
    if (b.dataset.act === 'back') { history.back(); return; }
    if (b.dataset.act === 'edit') { editing = !editing; render(tab); return; }
    if (b.dataset.slide) { setSlide(b.dataset.slide); return; }
    if (b.dataset.eye) { const h = new Set(prefs().hidden || []); h.has(b.dataset.eye) ? h.delete(b.dataset.eye) : h.add(b.dataset.eye); void savePrefs({ hidden: [...h] }); render(tab); return; }
    if (b.dataset.up || b.dataset.down) {
      const ids = orderedMusicLists().map(l => l.id);
      const id = b.dataset.up || b.dataset.down, i = ids.indexOf(id), j = b.dataset.up ? i - 1 : i + 1;
      if (j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      void savePrefs({ order: ids }); render(tab); return;
    }
    if (b.dataset.act === 'rain') {
      return player.play({ context_uri: RAIN_URI }, { title: 'Regengeräusche', sub: 'Spotify Playlist', context: 'Regengeräusche' });
    }
    if (b.dataset.clear) return clearProgress(b.dataset.clear);
    if (b.dataset.list) return push(tab, { type: 'list', id: b.dataset.list });
    if (b.dataset.series) return push(tab, { type: 'series', key: b.dataset.series });
    if (b.dataset.case) return push(tab, { type: 'case', id: b.dataset.case });
    if (b.dataset.track) return playList(v, Number(b.dataset.track));
    if (b.dataset.part) return playCase(albumById(v.id), false, Number(b.dataset.part));
    if (b.dataset.act === 'play-list') return playList(v, 0, Boolean(v.shuffle));
    if (b.dataset.act === 'shuffle-list') { v.shuffle = !v.shuffle; b.classList.toggle('on', v.shuffle); return; }
    if (b.dataset.act === 'more') return fillRows(tab, v, true);
    if (b.dataset.act === 'continue') return playCase(albumById(v.id), false);
    if (b.dataset.act === 'from-start') return playCase(albumById(v.id), true);
    if (b.dataset.act === 'open-player') return $('mini').click();
  });
  el.addEventListener('input', e => {
    if (!e.target.matches('[data-search]')) return;
    const v = stacks[tab].at(-1);
    v.q = e.target.value;
    if (v.type === 'list' || likedHome(tab, v)) fillRows(tab, v);
    else { const pos = e.target.selectionStart; render(tab); const s = el.querySelector('[data-search]'); s.focus(); s.setSelectionRange(pos, pos); }
  });
}

export async function init() {
  // Deep links: #/music/list/<id>, #/audio/case/<id>, #/audio/series/<key>
  const [, tab, kind, id] = location.hash.split('/');
  if (stacks[tab] && kind && id) stacks[tab].push({ type: kind, ...(kind === 'series' ? { key: id } : { id: decodeURIComponent(id) }) });
  render('music'); render('audio');
  bind('music'); bind('audio');
  loadPrefs().then(() => { render('music'); render('audio'); });
  const started = player.init();
  restoreLibrary().then(syncLib);
  const r = await started;
  needsLogin = r?.needsLogin;
  player.setContextOpener(uri => {
    const [, kind, cid] = uri.split(':');
    if (uri === RAIN_URI) {
      stacks.audio.length = 1;
      window.echoShowTab?.('audio');
      render('audio');
      screen('audio').querySelector('[data-act="rain"]').scrollIntoView({ block: 'center' });
    }
    else if (kind === 'album' && albumById(cid)) { window.echoShowTab?.('audio'); push('audio', { type: 'case', id: cid }); }
    else if (kind === 'show') { window.echoShowTab?.('audio'); push('audio', { type: 'list', id: `show:${cid}` }); }
    else if (kind === 'playlist') { window.echoShowTab?.('music'); push('music', { type: 'list', id: cid }); }
    else if (uri.endsWith(':collection')) { window.echoShowTab?.('music'); push('music', { type: 'list', id: 'liked' }); }
  });
  render('music'); render('audio');
  api('/api/lib/refresh', {}).catch(() => {});
  setTimeout(syncLib, 4000);
  return r;
}
