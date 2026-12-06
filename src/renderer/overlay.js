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

const ICONS = { go: '→', search: '⌕', tab: '▭', history: '↺', archive: '☰' };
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
    const icon = Object.assign(document.createElement('span'), { className: 'icon', textContent: ICONS[it.kind] || '·' });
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
