// Keeps the page's shell on the phone, so Lyra opens at once; each file is refreshed in the
// background and used from the next start on. The API is never cached here.
const CACHE = 'lyra-shell-v9';
const SHELL = ['/', '/style.css', '/app.js', '/util.js', '/player.js', '/sync.js', '/output.js', '/listen.js', '/swipe.js', '/settings.js', '/gestures.js', '/icon.svg', '/manifest.webmanifest'];

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.mode === 'navigate' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return;
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || fresh;
  }));
});
