// Swipe: one song at a time from the Pi's deck. Right saves it to Liked Songs, left skips.
// The 30-second preview starts at its loudest 10 seconds; the middle button stops and
// starts it.
import { $, esc, icon, api, toast, logo } from './util.js';
import * as player from './player.js';

const audio = () => $('swipe-audio');
let audioCtx = null, cards = [], current = null, started = false, loading = false, paused = false, visible = false;
const cache = new Map();
const seen = new Set();

function strongestStart(buffer) {
  const data = buffer.getChannelData(0), sr = buffer.sampleRate;
  if (buffer.duration < 14) return 0;
  const step = Math.floor(sr * 0.5), bins = [];
  for (let i = 0; i + step <= data.length; i += step) { let s = 0; for (let j = i; j < i + step; j += 8) s += data[j] * data[j]; bins.push(Math.sqrt(s / (step / 8))); }
  const W = 20;
  if (bins.length <= W) return 0;
  let sum = bins.slice(0, W).reduce((a, b) => a + b, 0), best = sum, at = 0;
  for (let i = 1; i + W <= bins.length; i++) { sum += bins[i + W - 1] - bins[i - 1]; if (sum > best * 1.02) { best = sum; at = i; } }
  return Math.max(0, at * 0.5 - 1);
}

function load(id) {
  if (!cache.has(id)) {
    const p = (async () => {
      const r = await fetch(`/api/preview/${id}`);
      if (!r.ok) throw new Error('no preview');
      const buf = await r.arrayBuffer();
      const url = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
      let start = 0;
      try { if (audioCtx) start = strongestStart(await audioCtx.decodeAudioData(buf.slice(0))); } catch { /* from 0 */ }
      return { url, start };
    })();
    p.catch(() => {});
    cache.set(id, p);
  }
  return cache.get(id);
}

let token = 0;
async function playCard(card) {
  const t = ++token;
  audio().pause();
  try {
    const { url, start } = await load(card.id);
    if (t !== token) return;
    card.start = start;
    audio().src = url;
    await new Promise(res => { audio().onloadedmetadata = res; audio().load(); });
    if (t !== token) return;
    audio().currentTime = start;
    if (started && visible && !paused) await audio().play();
  } catch { if (t === token) toast('No preview for this one'); }
  drawPause();
}

function drawPause() { const b = $('s-pause'); if (b) b.innerHTML = icon(audio().paused ? 'play' : 'pause', true); }

async function fetchMore() {
  if (loading) return;
  loading = true;
  try {
    const { cards: more } = await api('/api/deck?n=4');
    for (const c of more) if (!seen.has(c.id)) { seen.add(c.id); cards.push(c); load(c.id); }
  } catch (e) { toast(e.message); }
  loading = false;
  draw();
}

function cardEl(c, behind) {
  const el = document.createElement('div');
  el.className = 'scard' + (behind ? ' behind' : '');
  el.innerHTML = `<div class="cover" style="background-image:url('${esc(c.cover || '')}')"></div><div class="progress"><i></i></div>
    <div class="info"><div class="title">${esc(c.title)}</div><div class="artist">${esc(c.artist)}</div><div class="why">${esc(c.why || '')}</div></div>
    <div class="stamp like">LIKE</div><div class="stamp nope">NOPE</div>`;
  return el;
}

function draw() {
  const stack = $('stack');
  if (!stack) return;
  stack.querySelectorAll('.scard').forEach(e => e.remove());
  $('swipe-empty').classList.toggle('hidden', cards.length > 0);
  if (!cards.length) { current = null; if (!loading) setTimeout(fetchMore, 3000); return; }
  if (cards[1]) stack.appendChild(cardEl(cards[1], true));
  const top = cardEl(cards[0], false);
  stack.appendChild(top);
  drag(top);
  if (current !== cards[0]) { current = cards[0]; playCard(current); }
  if (cards.length < 3) fetchMore();
}

function decide(direction) {
  const card = cards[0];
  if (!card) return;
  const el = document.querySelector('.scard:not(.behind)');
  if (el) { el.style.transform = `translate(${direction === 'right' ? 140 : -140}%, 0) rotate(${direction === 'right' ? 25 : -25}deg)`; el.style.opacity = '0'; }
  cards.shift(); current = null; paused = false;
  setTimeout(draw, 170);
  api('/api/swipe', { id: card.id, direction }).then(r => {
    if (direction === 'right') toast(r.saved ? 'Saved to Liked Songs' : `Liked, not saved: ${r.note || 'Spotify error'}`);
  }).catch(e => toast(e.message));
}

async function undo() {
  const r = await api('/api/undo', {}).catch(e => ({ error: e.message }));
  if (!r.undone) return toast(r.error || 'Nothing to undo');
  const { cards: top } = await api('/api/deck?n=1');
  if (top[0]?.id === r.undone.id) { cards.unshift(top[0]); current = null; draw(); }
  toast(`Back: ${r.undone.title}`);
}

function togglePause() {
  if (!current) return;
  if (audio().paused) { paused = false; audio().play().catch(() => {}); } else { paused = true; audio().pause(); }
  drawPause();
}

function drag(el) {
  let x0 = 0, y0 = 0, dx = 0, dy = 0, down = false;
  const like = el.querySelector('.stamp.like'), nope = el.querySelector('.stamp.nope');
  el.addEventListener('pointerdown', e => { down = true; x0 = e.clientX; y0 = e.clientY; dx = dy = 0; el.classList.add('dragging'); el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', e => {
    if (!down) return;
    dx = e.clientX - x0; dy = e.clientY - y0;
    el.style.transform = `translate(${dx}px, ${dy * 0.25}px) rotate(${dx / 18}deg)`;
    like.style.opacity = Math.max(0, Math.min(1, dx / 90)); nope.style.opacity = Math.max(0, Math.min(1, -dx / 90));
  });
  const end = () => {
    if (!down) return;
    down = false; el.classList.remove('dragging');
    if (dx > 90) decide('right'); else if (dx < -90) decide('left');
    else if (Math.abs(dx) < 6 && Math.abs(dy) < 6) { el.style.transform = ''; togglePause(); }
    else { el.style.transform = ''; like.style.opacity = nope.style.opacity = 0; }
  };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
}

export function show(on) {
  visible = on;
  if (!on) { audio().pause(); drawPause(); return; }
  player.pauseIfLocal();
  if (started && current && !paused) audio().play().catch(() => {});
}

export function init() {
  $('screen-swipe').id = 'swipe-screen';
  const s = $('swipe-screen');
  s.classList.add('screen');
  s.innerHTML = `<div class="topbar">${logo()}<h1>Swipe</h1></div>
    <div id="swipe-start"><div><h1 style="margin:0 0 8px">Find new music</h1><p class="muted">Right: into your Liked Songs. Left: skip.<br>Each song starts at its strongest part.</p><button id="s-go" class="btn primary" style="margin-top:12px">${icon('play', true, 18)} Start</button></div></div>
    <div id="stack"><div id="swipe-empty" class="hidden">Looking for songs…</div></div>
    <div class="sctl">
      <button id="s-nope" class="nope" aria-label="Skip">${icon('x')}</button>
      <button id="s-undo" class="sm" aria-label="Undo">${icon('undo')}</button>
      <button id="s-pause" class="sm" aria-label="Stop or play">${icon('pause', true)}</button>
      <button id="s-like" class="like" aria-label="Like">${icon('heart', true)}</button>
    </div>`;
  $('s-like').onclick = () => decide('right');
  $('s-nope').onclick = () => decide('left');
  $('s-undo').onclick = undo;
  $('s-pause').onclick = togglePause;
  $('s-go').onclick = () => {
    started = true;
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    audioCtx.resume();
    audio().play().catch(() => {});
    $('swipe-start').classList.add('hidden');
    cache.clear();
    if (current) { const c = current; current = null; playCard(c); current = c; } else fetchMore();
  };
  audio().onended = () => { if (current) { audio().currentTime = current.start || 0; audio().play().catch(() => {}); } };
  audio().onplay = audio().onpause = drawPause;
  audio().ontimeupdate = () => {
    const bar = document.querySelector('.scard:not(.behind) .progress i');
    if (!bar || !audio().duration) return;
    const st = current?.start || 0;
    bar.style.width = `${Math.min(100, ((audio().currentTime - st) / Math.max(1, audio().duration - st)) * 100)}%`;
  };
  document.addEventListener('keydown', e => {
    if (!visible || e.target.matches('input, textarea')) return;
    if (e.key === 'ArrowRight') decide('right');
    if (e.key === 'ArrowLeft') decide('left');
    if (e.key === ' ') { e.preventDefault(); togglePause(); }
  });
  fetchMore();
}