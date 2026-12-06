// Echo: the page. Three tabs (Music, Hörspiele, Swipe), Settings behind the logo top left,
// a mini player above the tabs and a full player sheet. The shell is cached by a service worker, so it opens at once.
import { $ } from './util.js';
import * as listen from './listen.js';
import * as swipe from './swipe.js';
import * as settings from './settings.js';
import * as player from './player.js';
import * as gestures from './gestures.js';

const screens = { music: 'screen-music', audio: 'screen-audio', swipe: 'swipe-screen', settings: 'screen-settings' };
let tab = 'music', beforeSettings = 'music';
function show(name, dir = 0) {
  if (name === 'settings' && tab !== 'settings') beforeSettings = tab;
  // Swiping back into Music lands on the Playlists slide, the one next to Hörspiele.
  if (dir < 0 && name === 'music') listen.setSlide('lists');
  tab = name;
  for (const b of document.querySelectorAll('nav.tabs button')) b.classList.toggle('active', b.dataset.tab === name);
  for (const [k, id] of Object.entries(screens)) $(id).classList.toggle('hidden', k !== name);
  $('mini').style.display = name === 'swipe' ? 'none' : '';
  player.refreshVolume();
  swipe.show(name === 'swipe');
  if (name === 'music' || name === 'audio') listen.setActive(name);
  if (name === 'settings') settings.render();
  if (dir) {
    const el = $(screens[name]);
    el.style.transition = 'none'; el.style.transform = `translateX(${dir * 40}px)`; el.style.opacity = '.3';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.style.transition = 'transform .22s cubic-bezier(.2,.8,.2,1), opacity .22s'; el.style.transform = ''; el.style.opacity = '';
    }));
  }
}
window.echoShowTab = show;

// The logo opens Settings; its back arrow (or Android's back) returns to the tab you came from.
document.addEventListener('click', e => {
  if (e.target.closest('[data-settings]')) { history.pushState({ settings: true }, ''); show('settings'); }
  if (e.target.closest('[data-act="settings-back"]')) history.back();
});

for (const b of document.querySelectorAll('nav.tabs button')) b.onclick = () => {
  // Tapping the tab you are on goes back to its start.
  if (b.dataset.tab === tab && (tab === 'music' || tab === 'audio')) { while (listen.back(tab)); return; }
  show(b.dataset.tab);
};

// Android's back button: close a panel or the player, then go back inside the tab.
window.addEventListener('popstate', () => {
  for (const id of ['queue', 'devices']) if (!$(id).classList.contains('hidden')) { $(id).classList.add('hidden'); return; }
  if (player.closeSheet(true)) return;
  if (tab === 'settings') { show(beforeSettings); return; }
  if (tab === 'music' || tab === 'audio') listen.back(tab);
});

swipe.init();
gestures.init({ current: () => tab, show, step: (t, dir) => (t === 'music' || t === 'audio') && listen.step(t, dir) });
const [, start] = location.hash.split('/');
show(screens[start] ? start : 'music');
listen.init();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});