// Echo: swipe gestures for the phone.
// - mini player: sideways = next / previous song, up = open the player
// - full player: down = close it, sideways on the cover = next / previous
// - speaker and queue panels: down = close
// - screens and the tab bar: sideways = next / previous slide or tab (inside a list, right = back)
// Touch events, not pointer events: they let a vertical drag be taken over (preventDefault) once
// its direction is clear, which pointer events cannot do on Android without breaking scrolling.
import { $ } from './util.js';
import * as player from './player.js';

const LOCK = 10;   // px before the direction is decided
const FLICK = 0.5; // px per ms counts as a flick even if short

// One drag on an element. axis: 'x', 'y' or 'xy' (first clear direction wins).
// skip(target) leaves the touch alone; move(dx, dy, dir) and end(dx, dy, dir, flick) do the work.
function drag(el, { axis, skip, start, move, end }) {
  let s = null;
  el.addEventListener('touchstart', e => {
    if (e.touches.length !== 1 || (skip && skip(e.target))) { s = null; return; }
    const t = e.touches[0];
    s = { x: t.clientX, y: t.clientY, t: Date.now(), dir: null, dx: 0, dy: 0 };
  }, { passive: true });
  el.addEventListener('touchmove', e => {
    if (!s) return;
    const t = e.touches[0];
    s.dx = t.clientX - s.x; s.dy = t.clientY - s.y;
    if (!s.dir) {
      const ax = Math.abs(s.dx), ay = Math.abs(s.dy);
      if (ax < LOCK && ay < LOCK) return;
      const dir = ax > ay * 1.3 ? 'x' : ay > ax * 1.3 ? 'y' : null;
      if (!dir || !axis.includes(dir) || (start && start(dir, s.dx, s.dy) === false)) { s = null; return; }
      s.dir = dir;
    }
    if (e.cancelable) e.preventDefault();
    move && move(s.dx, s.dy, s.dir);
  }, { passive: false });
  const done = () => {
    if (!s) return;
    const d = s; s = null;
    if (!d.dir) return;
    const v = (d.dir === 'x' ? Math.abs(d.dx) : Math.abs(d.dy)) / Math.max(1, Date.now() - d.t);
    swallowClick();
    end && end(d.dx, d.dy, d.dir, v > FLICK);
  };
  el.addEventListener('touchend', done);
  el.addEventListener('touchcancel', () => { const d = s; s = null; if (d?.dir) end && end(0, 0, d.dir, false); });
}

// After a swipe the browser may still fire a click on what the finger started on.
let swallowUntil = 0;
function swallowClick() { swallowUntil = Date.now() + 350; }
document.addEventListener('click', e => { if (Date.now() < swallowUntil) { e.stopPropagation(); e.preventDefault(); } }, true);

function settle(el, transform = '') {
  el.style.transition = 'transform .22s cubic-bezier(.2,.8,.2,1), opacity .22s';
  el.style.transform = transform; el.style.opacity = '';
  setTimeout(() => { el.style.transition = ''; }, 240);
}

// Slide something out to one side, run the action, bring it back in from the other.
function swap(el, dir, action) {
  el.style.transition = 'transform .16s ease-in, opacity .16s';
  el.style.transform = `translateX(${dir > 0 ? -110 : 110}%)`; el.style.opacity = '0';
  action();
  setTimeout(() => {
    el.style.transition = 'none';
    el.style.transform = `translateX(${dir > 0 ? 60 : -60}%)`;
    requestAnimationFrame(() => settle(el));
  }, 170);
}

/* ---------- mini player ---------- */
function mini() {
  const el = $('mini'), inner = () => el.querySelectorAll('.art, .txt');
  drag(el, {
    axis: 'xy',
    move(dx, dy, dir) {
      if (dir === 'x') for (const n of inner()) { n.style.transform = `translateX(${dx}px)`; n.style.opacity = String(1 - Math.min(0.7, Math.abs(dx) / 200)); }
      else el.style.transform = `translateY(${Math.min(0, dy) / 3}px)`;
    },
    end(dx, dy, dir, flick) {
      if (dir === 'y') { settle(el); if (dy < -40 || (flick && dy < 0)) player.openSheet(); return; }
      if (Math.abs(dx) > 80 || (flick && Math.abs(dx) > 30)) {
        const n = dx < 0 ? 1 : -1;
        for (const x of inner()) swap(x, n, () => {});
        player.control(n > 0 ? 'next' : 'prev');
      } else for (const x of inner()) settle(x);
    },
  });
}

/* ---------- full player ---------- */
function sheet() {
  const el = $('sheet'), cover = $('sheet-cover');
  const skip = t => t.closest('#sheet-wave, input, .foot');
  // Sideways only counts when it starts on the cover.
  let coverTouch = false;
  el.addEventListener('touchstart', e => { coverTouch = Boolean(e.target.closest('.cover')); }, { passive: true, capture: true });
  drag(el, {
    axis: 'xy', skip,
    start(dir) { return dir === 'y' || coverTouch; },
    move(dx, dy, dir) {
      if (dir === 'y') { el.style.transition = 'none'; el.style.transform = `translateY(${Math.max(0, dy)}px)`; }
      else { cover.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`; cover.style.opacity = String(1 - Math.min(0.6, Math.abs(dx) / 300)); }
    },
    end(dx, dy, dir, flick) {
      if (dir === 'y') {
        el.style.transition = ''; el.style.transform = '';
        if (dy > 120 || (flick && dy > 40)) player.closeSheet();
        return;
      }
      if (Math.abs(dx) > 90 || (flick && Math.abs(dx) > 40)) {
        const n = dx < 0 ? 1 : -1;
        swap(cover, n, () => player.control(n > 0 ? 'next' : 'prev'));
      } else settle(cover);
    },
  });
}

/* ---------- panels: speakers, queue ---------- */
function panel(id) {
  const box = $(id), p = box.querySelector('.panel');
  drag(p, {
    axis: 'y',
    start(dir, dx, dy) { return dy > 0 && p.scrollTop <= 0; },
    move(dx, dy) { p.style.transition = 'none'; p.style.transform = `translateY(${Math.max(0, dy)}px)`; },
    end(dx, dy, dir, flick) {
      if (dy > 90 || (flick && dy > 30)) {
        p.style.transition = 'transform .18s ease-in'; p.style.transform = 'translateY(100%)';
        setTimeout(() => { box.classList.add('hidden'); p.style.transition = ''; p.style.transform = ''; }, 180);
      } else settle(p);
    },
  });
}

/* ---------- tabs ---------- */
const ORDER = ['music', 'audio', 'swipe'];
function tabs({ current, show, step }) {
  const go = dir => {
    const tab = current();
    if (step(tab, dir)) return;
    const i = ORDER.indexOf(tab);
    const next = ORDER[i + dir];
    if (i < 0 || !next) return;
    show(next, dir);
  };
  const opts = (skip, el) => ({
    axis: 'x', skip,
    move(dx) { el.style.transform = `translateX(${dx / 4}px)`; },
    end(dx, dy, dir, flick) {
      settle(el);
      if (Math.abs(dx) > 70 || (flick && Math.abs(dx) > 35)) go(dx < 0 ? 1 : -1);
    },
  });
  // On a screen, not on a song (those swipe into the queue), a slider or a sideways scroller.
  const skipScreen = t => t.closest('.row[data-uri], input, .cards, #sheet-wave');
  for (const id of ['screen-music', 'screen-audio']) drag($(id), opts(skipScreen, $(id)));
  const nav = document.querySelector('nav.tabs');
  drag(nav, { ...opts(null, nav), move() {} });
}

export function init(nav) {
  mini();
  sheet();
  panel('devices');
  panel('queue');
  tabs(nav);
}
