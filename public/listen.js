// Listen: your music and the Hörspiele, drawn from the library stored on this phone (and
// on the Pi), so it shows at once; updates from the Pi are merged in when they come.
import { $, esc, mmss, icon, api, toast, store, getStatus } from './util.js';
import * as player from './player.js';

let lib = store.get('echo.lib');      // { version, lists, tracks, hs: { series, albums, parts } }
let views = [{ type: 'home' }];
let needsLogin = false;
const PAGE = 150;

/* ---------- the library ---------- */
async function syncLib() {
  try {
    const r = await api(`/api/lib?v=${encodeURIComponent(lib?.version || '')}`);
    if (!r.same) {
      lib = r;
      if (!store.set('echo.lib', lib)) store.set('echo.lib', { ...lib, tracks: {} }); // too big for this phone's storage: keep the lists only
      render();
    }
    if (r.refreshing) setTimeout(syncLib, 8000);
  } catch { /* offline: keep what is stored */ }
}
const tracksOf = id => lib?.tracks?.[id] || null;
const albumById = id => lib?.hs?.albums?.find(a => a.id === id);
const partsOf = id => lib?.hs?.parts?.[id] || [];
const seriesName = key => lib?.hs?.series?.find(s => s.key === key)?.name || key;

/* ---------- views ---------- */
function push(v) { views.push(v); history.pushState({ view: views.length }, ''); render(); $('screen-listen').scrollTop = 0; }
export function back() { if (views.length > 1) { views.pop(); render(); return true; } return false; }

export function render() {
  const v = views.at(-1);
  const el = $('screen-listen');
  if (v.type === 'home') el.innerHTML = home();
  if (v.type === 'list') el.innerHTML = listView(v);
  if (v.type === 'series') el.innerHTML = seriesView(v);
  if (v.type === 'case') el.innerHTML = caseView(v);
  if (v.type === 'list') fillRows(v);
  markNow();
}

const top = (title, withBack) => `<div class="topbar">${withBack ? `<button class="back" data-act="back">${icon('back')}</button><h2>${esc(title)}</h2>` : `<h1>${esc(title)}</h1>`}<button class="chip" data-device-chip>${icon('speaker', false, 16)}<span>Speaker</span></button></div>`;

function home() {
  const lists = lib?.lists || [];
  const albums = lib?.hs?.albums || [];
  const cont = albums.filter(a => a.progress && !a.progress.done).sort((a, b) => b.progress.at - a.progress.at).slice(0, 8);
  const tile = l => l.kind === 'liked' ? `<div class="art tile-liked">${icon('heart', true)}</div>`
    : l.image ? `<div class="art" style="background-image:url('${esc(l.image)}')"></div>`
    : `<div class="art ${l.kind === 'discovery' ? 'tile-disc' : ''}">${icon(l.kind === 'discovery' ? 'sparkle' : 'list')}</div>`;
  const counts = key => albums.filter(a => a.series === key).length;
  return `${top('Echo')}
  ${needsLogin ? `<div id="banner">To play here, Spotify needs one more permission. <a href="/api/spotify/login">Reconnect Spotify</a></div>` : ''}
  <div class="page">
    ${cont.length ? `<h3 class="sec">Continue</h3><div class="cards">${cont.map(a => {
      const pct = a.tracks ? Math.round(((a.progress.n || 1) - 1) / a.tracks * 100) : 0;
      return `<button class="card" data-case="${a.id}"><div class="art" style="background-image:url('${esc(a.image || '')}')"><div class="bar" style="width:${Math.max(4, pct)}%"></div></div><div class="t1">Fall ${a.fall}: ${esc(a.title)}</div><div class="t2">Part ${a.progress.n || 1} of ${a.tracks}</div></button>`;
    }).join('')}</div>` : ''}
    <h3 class="sec">Music</h3>
    ${lists.length ? lists.map(l => `<button class="row" data-list="${esc(l.id)}">${tile(l)}<div class="txt"><div class="t1">${esc(l.kind === 'discovery' ? 'Discovery' : l.name)}</div><div class="t2">${l.kind === 'discovery' ? 'New every morning · ' : ''}${l.total} songs</div></div></button>`).join('')
      : `<p class="muted small">Your playlists are being loaded from Spotify. This happens once; after that they show at once.</p>`}
    <h3 class="sec">Hörspiele</h3>
    ${(lib?.hs?.series || [{ key: 'originale', name: 'Die Originale' }, { key: 'neue', name: 'Die neuen Fälle' }]).map(s => `<button class="row" data-series="${s.key}"><div class="art tile-hs">${icon('book')}</div><div class="txt"><div class="t1">Sherlock Holmes · ${esc(s.name)}</div><div class="t2">${counts(s.key) || '…'} cases</div></div></button>`).join('')}
  </div>`;
}

function listMeta(v) { return (lib?.lists || []).find(l => l.id === v.id) || { id: v.id, name: 'Playlist', total: 0, kind: 'playlist' }; }

function listView(v) {
  const l = listMeta(v);
  const name = l.kind === 'discovery' ? 'Discovery' : l.name;
  const art = l.kind === 'liked' ? `<div class="art tile-liked">${icon('heart', true, 48)}</div>` : `<div class="art${l.image ? '' : ' tile-disc'}" style="${l.image ? `background-image:url('${esc(l.image)}')` : ''}">${l.image ? '' : icon('sparkle', false, 48)}</div>`;
  const t = tracksOf(v.id);
  return `${top(name, true)}<div class="page">
    <div class="hero">${art}<div class="meta"><div class="t1">${esc(name)}</div><div class="t2">${l.total} songs${l.kind === 'discovery' ? ' · new every morning at 6' : ''}</div></div></div>
    <div class="actions"><button class="btn primary" data-act="play-list">${icon('play', true, 18)} Play</button><button class="btn round${v.shuffle ? ' on' : ''}" data-act="shuffle-list" aria-label="Shuffle">${icon('shuffle')}</button></div>
    ${t && t.length > 25 ? `<input class="search" data-search placeholder="Search in ${esc(name)}" value="${esc(v.q || '')}">` : ''}
    <div id="rows">${t ? '' : '<p class="muted small">Loading the songs…</p>'}</div><div id="more"></div>
  </div>`;
}

function fillRows(v, append = false) {
  const t = tracksOf(v.id);
  if (!t) return;
  const q = (v.q || '').toLowerCase();
  const idx = t.map((x, i) => i).filter(i => !q || `${t[i][1]} ${t[i][2]}`.toLowerCase().includes(q));
  v.shownUpTo = append ? v.shownUpTo + PAGE : PAGE;
  const html = idx.slice(append ? v.shownUpTo - PAGE : 0, v.shownUpTo).map(i => {
    const [uri, name, artists, , image, ms] = t[i];
    return `<button class="row" data-track="${i}" data-uri="${esc(uri)}"><div class="art sm" style="background-image:url('${esc(image || '')}')"></div><div class="txt"><div class="t1">${esc(name)}</div><div class="t2">${esc(artists || '')}</div></div><span class="end">${mmss(ms)}</span></button>`;
  }).join('');
  const rows = $('rows');
  if (!rows) return;
  if (append) rows.insertAdjacentHTML('beforeend', html); else rows.innerHTML = html || '<p class="muted small">Nothing found.</p>';
  $('more').innerHTML = v.shownUpTo < idx.length ? `<button class="btn" data-act="more" style="width:100%;margin-top:8px">Show more (${idx.length - v.shownUpTo})</button>` : '';
  markNow();
}

function seriesView(v) {
  const albums = (lib?.hs?.albums || []).filter(a => a.series === v.key);
  const q = (v.q || '').toLowerCase().trim();
  const num = q.match(/[0-9]+/)?.[0];
  const text = q.split(/\s+/).filter(w => w && w !== 'fall' && !/^[0-9]+$/.test(w)).join(' ');
  const shown = albums.filter(a => (!num || String(a.fall) === num) && (!text || a.title.toLowerCase().includes(text)));
  return `${top(seriesName(v.key), true)}<div class="page">
    <input class="search" data-search placeholder="Title or case number" value="${esc(v.q || '')}">
    ${shown.map(a => caseRow(a)).join('') || '<p class="muted small">Nothing found.</p>'}
  </div>`;
}

function caseRow(a) {
  const p = a.progress;
  const note = !p ? `${a.tracks || '?'} parts` : p.done ? '<span class="done-note">Heard</span>' : `<span class="progress-note">Part ${p.n || 1} of ${a.tracks} · ${mmss(p.positionMs)}</span>`;
  return `<button class="row" data-case="${a.id}"><div class="art" style="background-image:url('${esc(a.image || '')}')"></div><div class="txt"><div class="t1">Fall ${a.fall}: ${esc(a.title)}</div><div class="t2">${note}</div></div></button>`;
}

function caseView(v) {
  const a = albumById(v.id);
  if (!a) return `${top('Case', true)}<div class="page"><p class="muted">Not found.</p></div>`;
  const p = a.progress && !a.progress.done ? a.progress : null;
  const parts = partsOf(a.id);
  const playingHere = player.current()?.item?.album?.id === a.id && player.current()?.is_playing;
  return `${top(`Fall ${a.fall}`, true)}<div class="page">
    <div class="hero"><div class="art" style="background-image:url('${esc(a.image || '')}')"></div><div class="meta"><div class="t1">${esc(a.title)}</div><div class="t2">Sherlock Holmes · ${esc(seriesName(a.series))} · ${a.tracks} parts</div></div></div>
    <div class="actions">
      ${playingHere ? `<button class="btn primary" data-act="open-player">${icon('pause', true, 18)} Playing</button>`
        : p ? `<button class="btn primary" data-act="continue">${icon('play', true, 18)} Continue · Part ${p.n || 1}, ${mmss(p.positionMs)}</button><button class="btn" data-act="from-start">From the start</button>`
        : `<button class="btn primary" data-act="from-start">${icon('play', true, 18)} Play</button>`}
    </div>
    ${parts.map(([n, uri, ms]) => `<button class="row" data-part="${n}" data-uri="${esc(uri)}"><div class="art sm" style="font-weight:700;color:var(--muted)">${n}</div><div class="txt"><div class="t1">Part ${n}</div></div><span class="end">${p && p.n === n ? `<span class="progress-note">${mmss(p.positionMs)} / </span>` : ''}${mmss(ms)}</span></button>`).join('')}
  </div>`;
}

/* ---------- playing ---------- */
function playList(v, i = 0, shuffle = false) {
  const l = listMeta(v);
  const t = tracksOf(v.id) || [];
  const tr = t[i] || [];
  const meta = { title: tr[1] || l.name, sub: tr[2] || '', image: tr[4], ms: tr[5], context: l.name };
  const start = shuffle && t.length ? Math.floor(Math.random() * t.length) : i;
  const s = t[start] || [];
  if (shuffle) Object.assign(meta, { title: s[1] || l.name, sub: s[2] || '', image: s[4], ms: s[5] });
  if (l.kind === 'liked') {
    const uris = t.slice(start, start + 300).map(x => x[0]);
    const fallback = { uris };
    return getStatus().then(st => {
      const id = st?.spotify?.user?.id;
      const body = id ? { context_uri: `spotify:user:${id}:collection`, offset: { position: start } } : fallback;
      return player.play(body, meta, { shuffle, fallback });
    });
  }
  return player.play({ context_uri: `spotify:playlist:${l.id}`, offset: { position: start } }, meta, { shuffle });
}

function playCase(a, fromStart, partN) {
  const parts = partsOf(a.id);
  const p = !fromStart && !partN && a.progress && !a.progress.done ? a.progress : null;
  const n = partN || p?.n || 1;
  const part = parts.find(x => x[0] === n);
  const body = { context_uri: `spotify:album:${a.id}`, offset: part ? { uri: part[1] } : { position: n - 1 }, position_ms: p ? p.positionMs : 0 };
  player.play(body, { title: `Fall ${a.fall}: ${a.title}`, sub: `Part ${n} of ${a.tracks}`, image: a.image, ms: part?.[2], positionMs: body.position_ms, context: seriesName(a.series) }, { shuffle: false });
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
  store.set('echo.lib', lib);
});

function markNow() {
  const uri = player.current()?.item?.uri;
  for (const el of document.querySelectorAll('#screen-listen [data-uri]')) el.classList.toggle('now', el.dataset.uri === uri);
}

/* ---------- events ---------- */
export async function init() {
  // Deep links: #/list/<id>, #/series/<key>, #/case/<id>
  const [, kind, id] = location.hash.split('/');
  if (kind && id) views.push({ type: kind, ...(kind === 'series' ? { key: id } : { id }) });
  render(); // at once, from what is stored on the phone
  const r = await player.init();
  needsLogin = r?.needsLogin;
  player.setContextOpener(uri => {
    const [, kind, id] = uri.split(':');
    if (kind === 'album' && albumById(id)) push({ type: 'case', id });
    else if (kind === 'playlist') push({ type: 'list', id });
    else if (uri.endsWith(':collection')) push({ type: 'list', id: 'liked' });
  });
  render();
  syncLib();
  api('/api/lib/refresh', {}).catch(() => {});
  setTimeout(syncLib, 4000);

  const el = $('screen-listen');
  el.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const v = views.at(-1);
    if (b.dataset.act === 'back') { history.back(); return; }
    if (b.dataset.list) return push({ type: 'list', id: b.dataset.list });
    if (b.dataset.series) return push({ type: 'series', key: b.dataset.series });
    if (b.dataset.case) return push({ type: 'case', id: b.dataset.case });
    if (b.dataset.track) return playList(v, Number(b.dataset.track));
    if (b.dataset.part) return playCase(albumById(v.id), false, Number(b.dataset.part));
    if (b.dataset.act === 'play-list') return playList(v, 0, Boolean(v.shuffle));
    if (b.dataset.act === 'shuffle-list') { v.shuffle = !v.shuffle; b.classList.toggle('on', v.shuffle); return; }
    if (b.dataset.act === 'more') return fillRows(v, true);
    if (b.dataset.act === 'continue') return playCase(albumById(v.id), false);
    if (b.dataset.act === 'from-start') return playCase(albumById(v.id), true);
    if (b.dataset.act === 'open-player') return document.getElementById('mini').click();
  });
  el.addEventListener('input', e => {
    if (!e.target.matches('[data-search]')) return;
    const v = views.at(-1);
    v.q = e.target.value;
    if (v.type === 'list') fillRows(v);
    else { const pos = e.target.selectionStart; render(); const s = el.querySelector('[data-search]'); s.focus(); s.setSelectionRange(pos, pos); }
  });
}