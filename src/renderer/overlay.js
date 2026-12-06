'use strict';
// The command bar (Ctrl+T, Ctrl+L) and the find bar (Ctrl+F). Lives in its
// own transparent view above the tabs; the main process shows and hides it.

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
};
const KINDS = { tab: 'Switch to tab', history: '', archive: 'Archive', go: '', search: '' };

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

function renderResults() {
  $('results').replaceChildren(...items.map((it, i) => {
    const row = document.createElement('div');
    row.className = 'item' + (i === sel ? ' sel' : '');
    const icon = Object.assign(document.createElement('span'), { className: 'icon' });
    icon.innerHTML = ICONS[it.kind] || ICONS.go;
    if (it.favicon && it.kind !== 'go' && it.kind !== 'search') {
      const img = Object.assign(document.createElement('img'), { src: it.favicon, alt: '' });
      img.onload = () => icon.replaceChildren(img);
    }
    const title = Object.assign(document.createElement('span'), {
      className: 'title',
      textContent: it.kind === 'search' ? `Search "${it.title}"` : it.kind === 'go' ? displayUrl(it.url) : it.title,
    });
    const url = Object.assign(document.createElement('span'), { className: 'url', textContent: it.kind === 'search' || it.kind === 'go' ? '' : displayUrl(it.url) });
    const kind = Object.assign(document.createElement('span'), { className: 'kind', textContent: KINDS[it.kind] || '' });
    row.append(icon, title, url, kind);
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

// ---- opening ----

window.browser.on('open', (data) => {
  mode = data.mode;
  document.body.classList.toggle('find', mode === 'find');
  $('command').hidden = mode !== 'command';
  $('find').hidden = mode !== 'find';
  if (data.color) document.documentElement.style.setProperty('--space', data.color);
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
  } else {
    lastFind = '';
    $('fq').focus();
    $('fq').select();
    if ($('fq').value) find(true);
  }
});
