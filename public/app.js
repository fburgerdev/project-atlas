// Echo: the page. Three tabs (Listen, Swipe, Settings), a mini player above them and a
// full player sheet. The shell is cached by a service worker, so it opens at once.
import { $ } from './util.js';
import * as listen from './listen.js';
import * as swipe from './swipe.js';
import * as settings from './settings.js';
import * as player from './player.js';

let tab = 'listen';
function show(name) {
  tab = name;
  for (const b of document.querySelectorAll('nav.tabs button')) b.classList.toggle('active', b.dataset.tab === name);
  $('screen-listen').classList.toggle('hidden', name !== 'listen');
  $('swipe-screen').classList.toggle('hidden', name !== 'swipe');
  $('screen-settings').classList.toggle('hidden', name !== 'settings');
  $('mini').style.display = name === 'swipe' ? 'none' : '';
  swipe.show(name === 'swipe');
  if (name === 'settings') settings.render();
}

for (const b of document.querySelectorAll('nav.tabs button')) b.onclick = () => show(b.dataset.tab);

// Android's back button: close the player, then go back inside Listen.
window.addEventListener('popstate', () => {
  if (player.closeSheet(true)) return;
  if (tab === 'listen') listen.back();
});

swipe.init();
show('listen');
listen.init();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});