'use strict';
// The browser's overlay, in its own transparent view above the tabs: the command bar
// (Ctrl+T, Ctrl+L), the find bar (Ctrl+F), the "Save password?" bar and the Passwords
// panel. The main process shows, places and hides it.

const $ = (id) => document.getElementById(id);
const send = (type, payload) => window.browser.send(type, payload);

let mode = null;
let target = 'new';
let items = [];
let sel = 0;
let seq = 0;
let itemsFor = null; // the text the shown list belongs to

const ICONS = {
  go: '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.3-4.3"/></svg>',
  tab: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="2.5"/></svg>',
  history: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg>',
  archive: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11h14V8M10 12h4"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c1.2-3.3 3.8-5 7-5s5.8 1.7 7 5"/></svg>',
  key: '<svg viewBox="0 0 24 24"><circle cx="8" cy="12" r="3.5"/><path d="M11.5 12H21M18 12v3M15 12v2"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 7V4.5h4V7M6.5 7l1 13h9l1-13"/></svg>',
};
const KINDS = { tab: 'Switch to tab', history: '', archive: 'Archive', go: '', search: '', space: 'Go to space' };

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

function displayUrl(url) {
  try {
    const u = new URL(url);
    return u.host.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname);
  } catch {
    return url;
  }
}

function close() {
  mode = null;
  send('overlayClose');
}

// ---- command bar ----

function renderResults() {
  $('results').replaceChildren(...items.map((it, i) => {
    const icon = el('span', { class: 'icon', html: ICONS[it.kind] || ICONS.go });
    if (it.kind === 'space') icon.replaceChildren(el('span', { class: 'space-dot', style: `background:${it.color}` }));
    if (it.favicon && it.kind !== 'go' && it.kind !== 'search') {
      const img = el('img', { src: it.favicon, alt: '' });
      img.onload = () => icon.replaceChildren(img);
    }
    const row = el('div', { class: 'item' + (i === sel ? ' sel' : '') },
      icon,
      el('span', { class: 'title', text: it.kind === 'search' ? `Search "${it.title}"` : it.kind === 'go' ? displayUrl(it.url) : it.title }),
      el('span', { class: 'url', text: it.kind === 'search' || it.kind === 'go' || it.kind === 'space' ? '' : displayUrl(it.url) }),
      el('span', { class: 'kind', text: KINDS[it.kind] || '' }));
    row.onmousemove = () => { if (sel !== i) { sel = i; renderResults(); } };
    row.onmousedown = (e) => { e.preventDefault(); choose(i); };
    return row;
  }));
}

async function update() {
  const text = $('q').value;
  const mine = ++seq;
  const result = await window.browser.suggest(text);
  if (mine !== seq) return;
  items = result;
  itemsFor = text;
  sel = 0;
  renderResults();
}

function choose(i) {
  const item = items[i];
  mode = null;
  send('overlayChoose', { item, target });
}

$('q').addEventListener('input', update);
$('q').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); close(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); renderResults(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); renderResults(); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    const text = $('q').value;
    if (!text.trim()) return close();
    // Enter before the list caught up still does what was typed
    if (itemsFor !== text) {
      seq++;
      window.browser.suggest(text).then((r) => { items = r; itemsFor = text; choose(0); });
    } else choose(sel);
  }
});
$('shade').addEventListener('mousedown', close);

// ---- find ----

let lastFind = '';
function find(forward) {
  const text = $('fq').value;
  const findNext = text !== lastFind; // a new search starts a new session
  lastFind = text;
  send('find', { text, forward, findNext });
  if (!text) $('count').textContent = '';
}
$('fq').addEventListener('input', () => find(true));
$('fq').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); close(); }
  else if (e.key === 'Enter') { e.preventDefault(); find(!e.shiftKey); }
});
$('fnext').onclick = () => find(true);
$('fprev').onclick = () => find(false);
$('fclose').onclick = close;

window.browser.on('found', (r) => {
  $('count').textContent = r.matches ? `${r.activeMatchOrdinal}/${r.matches}` : $('fq').value ? '0/0' : '';
});

// ---- save password ----

$('sp-save').onclick = () => { mode = null; send('pwAnswer', { choice: 'save' }); };
$('sp-never').onclick = () => { mode = null; send('pwAnswer', { choice: 'never' }); };
$('sp-close').onclick = () => { mode = null; send('pwAnswer', { choice: 'dismiss' }); };

// ---- passwords panel ----

let logins = [];
let revealed = new Map(); // id -> password, while the panel is open

function ago(ts) {
  if (!ts) return '';
  const d = Math.round((Date.now() - ts) / 86400000);
  return d < 1 ? 'today' : d < 2 ? 'yesterday' : d < 60 ? `${d} days ago` : `${Math.round(d / 30)} months ago`;
}

function renderLogins() {
  const q = $('pq').value.trim().toLowerCase();
  const shown = logins.filter((l) => !q || `${l.host} ${l.name} ${l.username}`.toLowerCase().includes(q));
  $('pcount').textContent = `${logins.length} login${logins.length === 1 ? '' : 's'}`;
  $('plist').replaceChildren(...shown.map((l) => {
    const secret = revealed.get(l.id);
    const icon = el('span', { class: 'icon', html: ICONS.key });
    const fav = el('img', { src: `https://${l.host}/favicon.ico`, alt: '' });
    fav.onload = () => icon.replaceChildren(fav);
    return el('div', { class: 'login' },
      icon,
      el('div', { class: 'who' },
        el('span', { class: 'site', text: l.host }),
        el('span', { class: 'user', text: l.username || '(no username)' })),
      el('span', { class: 'secret' + (secret ? ' on' : ''), text: secret || '••••••••••' }),
      el('div', { class: 'acts' },
        el('button', { title: 'Copy username', html: ICONS.user, onclick: () => send('pwCopy', { id: l.id, field: 'username' }) }),
        el('button', { title: 'Copy password', html: ICONS.key, onclick: () => send('pwCopy', { id: l.id, field: 'password' }) }),
        el('button', { title: secret ? 'Hide' : 'Show password', html: ICONS.eye, onclick: async () => {
          if (revealed.has(l.id)) revealed.delete(l.id);
          else revealed.set(l.id, await window.browser.reveal(l.id));
          renderLogins();
        } }),
        el('button', { class: 'danger', title: 'Delete', html: ICONS.trash, onclick: () => {
          if (!confirm(`Delete the login for ${l.host}${l.username ? ` (${l.username})` : ''}?`)) return;
          send('pwDelete', { id: l.id });
          setTimeout(loadLogins, 400);
        } })));
  }));
  $('pempty').hidden = shown.length > 0;
  $('pempty').textContent = logins.length ? 'Nothing matches.' : 'No logins yet. They are saved when you log in, or imported from a CSV.';
}

async function loadLogins() {
  const data = await window.browser.logins();
  if (!data) return;
  const locked = data.status.state !== 'ready';
  $('plocked').hidden = !locked;
  $('plocked').textContent = locked ? data.status.reason : '';
  logins = data.entries;
  renderLogins();
}

$('pq').addEventListener('input', renderLogins);
$('pq').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
$('pimport').onclick = () => { send('pwImport'); setTimeout(loadLogins, 1500); };
$('pclose').onclick = close;
$('pshade').addEventListener('mousedown', close);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && mode && mode !== 'command' && mode !== 'find') { e.preventDefault(); close(); } });
document.addEventListener('visibilitychange', () => { if (document.hidden) revealed.clear(); });

// ---- opening ----

window.browser.on('open', (data) => {
  mode = data.mode;
  document.body.dataset.mode = mode;
  for (const id of ['command', 'find', 'save-password', 'passwords']) $(id).hidden = mode !== id;
  $('shade').hidden = mode !== 'command';
  $('pshade').hidden = mode !== 'passwords';
  if (data.color) document.documentElement.style.setProperty('--space', data.color);
  revealed = new Map();
  if (mode === 'command') {
    target = data.target || 'new';
    $('q').value = data.text || '';
    $('q').placeholder = target === 'current' ? 'Go to address or search' : 'Search or enter address';
    items = [];
    itemsFor = null;
    renderResults();
    $('q').focus();
    $('q').select();
    update();
  } else if (mode === 'find') {
    lastFind = '';
    $('fq').focus();
    $('fq').select();
    if ($('fq').value) find(true);
  } else if (mode === 'save-password') {
    $('sp-title').textContent = data.update ? `Update the password for ${data.host}?` : `Save the login for ${data.host}?`;
    $('sp-user').textContent = data.username || '(no username)';
    $('sp-save').textContent = data.update ? 'Update' : 'Save';
    $('sp-save').focus();
  } else if (mode === 'passwords') {
    $('pq').value = '';
    logins = [];
    renderLogins();
    loadLogins();
    $('pq').focus();
  }
});
