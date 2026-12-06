// Echo's gestures, on top of taps. Built on touch events (they keep coming while the
// browser scrolls, unlike pointer events), so they work the same on the phone everywhere:
//  - mini player: swipe left = next song, right = previous, up = open the full player
//  - full player: swipe the cover left/right = next/previous, swipe down = close it
//  - speaker list and queue: swipe the panel down = close it
//  - a tab's screen: swipe sideways = next/previous tab (Music's two slides count as steps,
//    and inside an opened list a swipe right goes back). A sideways swipe that starts on a
//    song still queues it, and one on the Swipe card still rates it.
// Swipes starting at the very edge of the screen are left to Android's back gesture.
import { $ } from './util.js';

const EDGE = 24;

// One gesture on one element. axis: 'x', 'y' or 'xy' (decided by the first 12 px).
// move(dx, dy, axis) lets the element follow the finger; done(dx, dy, axis, fast) decides.
export function onSwipe(el, { axis = 'x', ignore = null, move = () => {}, done = () => {}, cancel = () => {} }) {
  let x0 = 0, y0 = 0, t0 = 0, dir = null, on = false, dx = 0, dy = 0;
  el.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) { on = false; return; }
    const t = e.touches[0];
    if (t.clientX < EDGE || t.clientX > window.innerWidth - EDGE) { on = false; return; }
    if (ignore && ignore(e.target)) { on = false; return; }
    on = true; dir = null; x0 = t.clientX; y0 = t.clientY; t0 = Date.now(); dx = dy = 0;
  }, { passive: true });
  el.addEventListener('touchmove', e => {
    if (!on) return;
    const t = e.touches[0];
    dx = t.clientX - x0; dy = t.clientY - y0;
    if (!dir) {
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
      dir = Math.abs(dx) > Math.abs(dy) * 1.3 ? 'x' : Math.abs(dy) > Math.abs(dx) * 1.3 ? 'y' : null;
      if (!dir || !axis.includes(dir)) { on = false; cancel(); return; }
    }
    move(dx, dy, dir);
  }, { passive: true });
  const end = () => {
    if (!on) return;
    on = false;
    if (!dir) return;
    const ms = Date.now() - t0, d = dir === 'x' ? dx : dy;
    const fast = Math.abs(d) / Math.max(1, ms) > 0.5 && Math.abs(d) > 40;
    done(dx, dy, dir, fast);
  };
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', () => { if (on) { on = false; cancel(); } });
}

// A tap after a swipe should not count as a tap.
let swipedAt = 0;
export const justSwiped = () => Date.now() - swipedAt < 400;
const mark = () => { swipedAt = Date.now(); };

const spring = (el, transform = '') => {
  el.style.transition = 'transform .22s cubic-bezier(.2,.8,.2,1)';
  el.style.transform = transform;
  setTimeout(() => { el.style.transition = ''; }, 240);
};

export function init({ player, tabs }) {
  // Mini player
  const mini = $('mini');
  onSwipe(mini, {
    axis: 'xy',
    move(dx, dy, dir) { mini.style.transform = dir === 'x' ? `translateX(${dx * 0.6}px)` : `translateY(${Math.min(0, dy) * 0.5}px)`; },
    done(dx, dy, dir, fast) {
      spring(mini);
      if (dir === 'x' && (Math.abs(dx) > 70 || fast)) { mark(); player.skip(dx < 0 ? 'next' : 'prev'); }
      if (dir === 'y' && (dy < -50 || (fast && dy < 0))) { mark(); player.openSheet(); }
    },
    cancel() { spring(mini); },
  });

  // Full player: cover sideways, the whole sheet down
  const sheet = $('sheet'), cover = $('sheet-cover');
  onSwipe(sheet, {
    axis: 'xy',
    ignore: t => Boolean(t.closest('#sheet-wave, input, .ctl, .foot')),
    move(dx, dy, dir) {
      if (dir === 'x') cover.style.transform = `translateX(${dx * 0.8}px) rotate(${dx / 40}deg)`;
      else if (dy > 0) sheet.style.transform = `translateY(${dy}px)`;
    },
    done(dx, dy, dir, fast) {
      if (dir === 'x') {
        if (Math.abs(dx) > 80 || fast) {
          mark();
          const out = dx < 0 ? -1 : 1;
          spring(cover, `translateX(${out * 120}%)`);
          setTimeout(() => { cover.style.transition = 'none'; cover.style.transform = `translateX(${-out * 60}%)`; requestAnimationFrame(() => spring(cover)); }, 200);
          player.skip(dx < 0 ? 'next' : 'prev');
        } else spring(cover);
        return;
      }
      if (dy > 110 || (fast && dy > 0)) { mark(); sheet.style.transform = ''; player.closeSheet(); }
      else spring(sheet);
    },
    cancel() { spring(cover); spring(sheet); },
  });

  // Speaker list and queue: pull the panel down to close (the queue only from its top)
  for (const id of ['devices', 'queue']) {
    const wrap = $(id), panel = wrap.querySelector('.panel');
    onSwipe(panel, {
      axis: 'y',
      ignore: () => panel.scrollTop > 2,
      move(dx, dy) { if (dy > 0) panel.style.transform = `translateY(${dy}px)`; },
      done(dx, dy, dir, fast) {
        if (dy > 90 || (fast && dy > 0)) {
          mark();
          spring(panel, 'translateY(100%)');
          setTimeout(() => { wrap.classList.add('hidden'); panel.style.transform = ''; }, 200);
        } else spring(panel);
      },
      cancel() { spring(panel); },
    });
  }

  // Tabs: sideways on a screen, or on the tab bar
  const onScreen = t => Boolean(t.closest('.row[data-uri], .scard, input, canvas, .hscroll, #stack'));
  for (const el of [...document.querySelectorAll('.screen'), document.querySelector('nav.tabs')]) {
    onSwipe(el, {
      axis: 'x',
      ignore: onScreen,
      done(dx, dy, dir, fast) {
        if (Math.abs(dx) < 80 && !fast) return;
        mark();
        tabs.step(dx < 0 ? 1 : -1);
      },
    });
  }
}
