// Echo: the page. Four tabs (Music, Hörspiele, Swipe, Settings), a mini player above them
// and a full player sheet. The shell is cached by a service worker, so it opens at once.
import { $ } from './util.js';
import * as listen from './listen.js';
import * as swipe from './swipe.js';
import * as settings from './settings.js';
import * as player from './player.js';

const screens = { music: 'screen-music', audio: 'screen-audio', swipe: 'swipe-screen', settings: 'screen-settings' };
let tab = 'music';
function show(name) {
  tab = name;
  for (const b of document.querySelectorAll('nav.tabs button')) b.classList.toggle('active', b.dataset.tab === name);
  for (const [k, id] of Object.entries(screens)) $(id).classList.toggle('hidden', k !== name);
  $('mini').style.display = name === 'swipe' ? 'none' : '';
  swipe.show(name === 'swipe');
  if (name === 'music' || name === 'audio') listen.setActive(name);
  if (name === 'settings') settings.render();
}
window.echoShowTab = show;

for (const b of document.querySelectorAll('nav.tabs button')) b.onclick = () => {
  // Tapping the tab you are on goes back to its start.
  if (b.dataset.tab === tab && (tab === 'music' || tab === 'audio')) { while (listen.back(tab)); return; }
  show(b.dataset.tab);
};

// Android's back button: close a panel or the player, then go back inside the tab.
window.addEventListener('popstate', () => {
  for (const id of ['queue', 'devices']) if (!$(id).classList.contains('hidden')) { $(id).classList.add('hidden'); return; }
  if (player.closeSheet(true)) return;
  if (tab === 'music' || tab === 'audio') listen.back(tab);
});

swipe.init();
const [, start] = location.hash.split('/');
show(screens[start] ? start : 'music');
listen.init();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});