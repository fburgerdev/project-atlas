'use strict';
// The sidebar: draws the view model the main process sends, and sends back
// what was clicked. It holds no state of its own beyond what is on screen.

const $ = (id) => document.getElementById(id);
const send = (type, payload) => window.browser.send(type, payload);

let model = null;
let panel = null; // null | 'archive' | 'settings'
let dragging = null; // tab id being dragged
let pendingRender = false;
let lastKey = '';

const ENGINES = [
  ['Google', 'https://www.google.com/search?q=%s'],
  ['DuckDuckGo', 'https://duckduckgo.com/?q=%s'],
  ['Bing', 'https://www.bing.com/search?q=%s'],
  ['Ecosia', 'https://www.ecosia.org/search?q=%s'],
  ['Brave', 'https://search.brave.com/search?q=%s'],
  ['Perplexity', 'https://www.perplexity.ai/search?q=%s'],
];

function displayUrl(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return url;
    return u.host.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname);
  } catch {
    return url || '';
  }
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

const ICON = {
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  audio: '<svg viewBox="0 0 24 24"><path d="M4 10v4h3.5L12 18V6L7.5 10H4z"/><path d="M16 9.5a3.5 3.5 0 0 1 0 5M18.5 7a7 7 0 0 1 0 10"/></svg>',
  split: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M12 5v14"/></svg>',
  restore: '<svg viewBox="0 0 24 24"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4 4.5V9h4.5"/></svg>',
};

function icon(cls, svg) {
  const span = el('span', { class: cls });
  span.innerHTML = svg;
  return span;
}

function favicon(tab) {
  const box = el('span', { class: 'fav' });
  const letter = () => {
    box.classList.remove('img');
    box.textContent = (displayUrl(tab.url)[0] || '·').toUpperCase();
  };
  if (tab.favicon) {
    box.classList.add('img');
    const img = el('img', { src: tab.favicon, alt: '' });
    img.onerror = () => { img.remove(); letter(); };
    box.append(img);
  } else letter();
  return box;
}

function tabRow(tab, space) {
  const inSplit = space.split && (space.split.left === tab.id || space.split.right === tab.id);
  const classes = ['row', 'tab'];
  if (tab.id === space.activeTabId) classes.push('active');
  if (!tab.loaded) classes.push('unloaded');
  if (tab.loading) classes.push('loading');
  if (inSplit) classes.push('split');
  const row = el('div', {
    class: classes.join(' '),
    draggable: 'true',
    title: `${tab.title}\n${tab.url}`,
    dataset: { id: tab.id },
    onmousedown: (e) => {
      if (e.button === 0 && !e.target.closest('.x')) send('activateTab', { tabId: tab.id });
      if (e.button === 1) { e.preventDefault(); send('closeTab', { tabId: tab.id }); }
    },
    oncontextmenu: (e) => { e.preventDefault(); send('tabMenu', { tabId: tab.id }); },
    ondragstart: (e) => { dragging = tab.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', tab.url); },
    ondragend: () => { dragging = null; clearDropMarks(); if (pendingRender) render(); },
  },
  favicon(tab),
  el('span', { class: 'title', text: tab.title || displayUrl(tab.url) }),
  tab.audible ? icon('badge', ICON.audio) : null,
  icon('splitmark', ICON.split),
  (() => {
    const x = el('button', { class: 'x', title: tab.pinned ? 'Back to pinned page' : 'Close (Ctrl+W)', onclick: () => send('closeTab', { tabId: tab.id }) });
    x.innerHTML = ICON.close;
    return x;
  })());
  return row;
}

// ---- drag and drop between and within the lists, and onto space dots ----

function clearDropMarks() {
  document.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((n) => n.classList.remove('drop-before', 'drop-after', 'drop-into'));
}

function dropTarget(list, e) {
  const rows = [...list.querySelectorAll('.row')];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].getBoundingClientRect();
    if (e.clientY < r.top + r.height / 2) return { index: i, row: rows[i], before: true };
  }
  return { index: rows.length, row: rows[rows.length - 1], before: false };
}

for (const list of [$('pinned'), $('tabs')]) {
  list.addEventListener('dragover', (e) => {
    if (!dragging) return;
    e.preventDefault();
    clearDropMarks();
    const t = dropTarget(list, e);
    if (t.row) t.row.classList.add(t.before ? 'drop-before' : 'drop-after');
    else list.classList.add('drop-into');
  });
  list.addEventListener('dragleave', (e) => { if (!list.contains(e.relatedTarget)) clearDropMarks(); });
  list.addEventListener('drop', (e) => {
    if (!dragging) return;
    e.preventDefault();
    const { index } = dropTarget(list, e);
    send('moveTab', { tabId: dragging, spaceId: model.space.id, list: list.dataset.list, index });
    dragging = null;
    clearDropMarks();
  });
}

// ---- drawing ----

function renderSpaces() {
  const box = $('spaces');
  // The areas in their order, Home last: the same order as the number keys.
  const ordered = [...model.spaces].sort((x, y) => (x.number || 99) - (y.number || 99));
  box.replaceChildren(...ordered.map((s) => {
    const b = el('button', {
      class: 'chip' + (s.id === model.space.id ? ' active' : ''),
      title: s.number ? `${s.name}  ·  Ctrl ${s.number} or Alt ${s.number}` : s.name,
      style: `--c:${s.color}`,
      onclick: () => send('switchSpace', { spaceId: s.id }),
      oncontextmenu: (e) => { e.preventDefault(); send('spaceMenu', { spaceId: s.id }); },
      ondragover: (e) => { if (dragging) { e.preventDefault(); b.classList.add('drop-into'); } },
      ondragleave: () => b.classList.remove('drop-into'),
      ondrop: (e) => {
        if (!dragging) return;
        e.preventDefault();
        send('moveTab', { tabId: dragging, spaceId: s.id, list: 'tabs', index: 0 });
        dragging = null;
        clearDropMarks();
      },
    }, el('span', { class: 'dot' }), el('span', { class: 'name', text: s.name }));
    return b;
  }));
}

function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 60) return `${Math.max(1, m)} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} d`;
}

function dayGroup(ts) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const day = 86400000;
  if (ts >= start.getTime()) return 'Today';
  if (ts >= start.getTime() - day) return 'Yesterday';
  if (ts >= start.getTime() - 6 * day) return 'This week';
  return 'Earlier';
}

// replaceChildren would write a left-out (null) part as the text "null".
const fill = (box, ...nodes) => box.replaceChildren(...nodes.filter(Boolean));

function closePanel() {
  if (!panel) return;
  panel = null;
  render();
}

function renderPanel() {
  const box = $('panel');
  $('lists').hidden = !!panel;
  box.hidden = !panel;
  $('archive-btn').classList.toggle('on', panel === 'archive');
  $('settings-btn').classList.toggle('on', panel === 'settings');
  if (!panel) return box.replaceChildren();

  if (panel === 'archive') {
    const entries = model.archive;
    const rows = [];
    let group = '';
    entries.forEach((a, index) => {
      const g = dayGroup(a.closedAt);
      if (g !== group) { group = g; rows.push(el('div', { class: 'group', text: g })); }
      const restore = el('span', { class: 'restore', title: 'Open again' });
      restore.innerHTML = ICON.restore;
      rows.push(el('div', {
        class: 'row arch',
        title: `${a.title || ''}\n${a.url}`,
        onclick: () => { send('restoreArchived', { index }); closePanel(); },
      }, favicon(a),
      el('span', { class: 'lines' }, el('span', { class: 'title', text: a.title || displayUrl(a.url) }), el('span', { class: 'host', text: displayUrl(a.url) })),
      el('span', { class: 'when', text: ago(a.closedAt) }),
      restore));
    });
    fill(box,
      el('h3', {}, el('span', { text: entries.length ? `Archive · ${entries.length}` : 'Archive' }), entries.length ? el('button', { text: 'Clear', onclick: () => send('clearArchive') }) : null),
      entries.length ? null : el('div', { class: 'empty-arch' }, el('div', { class: 'big', text: 'Nothing archived' }), el('div', { text: 'Closed tabs, and tabs not opened for a while, land here.' })),
      ...rows,
    );
    return;
  }

  const s = model.settings;
  const known = ENGINES.some(([, url]) => url === s.searchEngine);
  const engine = el('select', { onchange: (e) => {
    if (e.target.value === 'custom') return render();
    send('setSetting', { key: 'searchEngine', value: e.target.value });
  } }, ...ENGINES.map(([name, url]) => {
    const o = el('option', { value: url, text: name });
    o.selected = url === s.searchEngine;
    return o;
  }), (() => { const o = el('option', { value: 'custom', text: 'Other…' }); o.selected = !known; return o; })());
  const custom = el('input', { value: s.searchEngine, placeholder: 'https://example.org/search?q=%s', onchange: (e) => send('setSetting', { key: 'searchEngine', value: e.target.value }) });
  const hours = el('input', { type: 'number', min: '0', step: '1', value: String(s.archiveAfterHours), onchange: (e) => send('setSetting', { key: 'archiveAfterHours', value: e.target.value }) });
  const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const sync = model.sync;
  const syncLine = !sync ? '' : sync.error ? `Not saved to GitHub: ${sync.error}` : sync.lastPush ? `Saved to GitHub at ${time(sync.lastPush)}` : sync.enabled ? 'Up to date with GitHub' : 'Not saved to GitHub (test profile)';
  const lg = model.logins;
  const loginLine = !lg ? '' : lg.state === 'ready' ? `${lg.count} saved login${lg.count === 1 ? '' : 's'}, encrypted with your age key` : lg.reason;
  fill(box,
    el('h3', {}, el('span', { text: 'Your data' })),
    el('div', { class: 'note' + (lg && lg.state !== 'ready' ? ' bad' : ''), text: loginLine }),
    el('div', { class: 'buttons' },
      el('button', { class: 'pill', text: 'Passwords…', onclick: () => send('command', { name: 'passwords' }) }),
      el('button', { class: 'pill', text: 'Import from Dia…', onclick: () => send('importDia') })),
    el('div', { class: 'note' + (sync && sync.error ? ' bad' : ''), text: syncLine }),
    el('div', { class: 'buttons' }, el('button', { class: 'pill', text: 'Save to GitHub now', onclick: () => send('syncNow') })),
    el('h3', {}, el('span', { text: 'Settings' })),
    el('label', {}, 'Search engine', engine),
    known ? null : el('label', {}, 'Address, %s is the search', custom),
    el('label', {}, 'Archive unpinned tabs after (hours, 0 = never)', hours),
    el('div', { class: 'note', text: 'Pinned tabs never go to the archive. Closing a pinned tab only brings it back to its pinned page.' }),
  );
}

function renderDownloads() {
  const active = model.downloads.filter((d) => d.state === 'progressing');
  $('downloads').replaceChildren(...active.map((d) => {
    const pct = d.total ? Math.round((100 * d.received) / d.total) : 0;
    return el('div', { class: 'row', title: d.path }, el('span', { class: 'title', text: `↓ ${d.name}` }), el('span', { class: 'when', text: d.total ? `${pct}%` : '' }), el('span', { class: 'bar', style: `width:${pct}%` }));
  }));
}

function render() {
  if (!model) return;
  if (dragging) { pendingRender = true; return; }
  if (document.activeElement && document.activeElement.matches('#panel input, #space-head input')) { pendingRender = true; return; }
  pendingRender = false;
  if (panel === 'archive' && panelSpaceId && panelSpaceId !== model.space.id) panel = null;
  panelSpaceId = model.space.id;
  const key = JSON.stringify(model) + panel;
  if (key === lastKey) return;
  lastKey = key;

  const { space, nav } = model;
  document.documentElement.style.setProperty('--space', space.color);
  document.documentElement.style.setProperty('--w', model.settings.sidebarWidth + 'px');
  document.body.classList.toggle('hidden-sidebar', model.sidebarHidden);
  $('back').disabled = !nav.canGoBack;
  $('forward').disabled = !nav.canGoForward;
  $('reload').disabled = !nav.url;
  $('urlbox').classList.toggle('loading', !!nav.loading);
  let host = '';
  try { host = new URL(nav.url).host.replace(/^www\./, ''); } catch {}
  $('url-host').textContent = nav.url ? host || displayUrl(nav.url) : 'Search or enter address';
  $('url-title').textContent = nav.url && nav.title && nav.title !== nav.url ? nav.title : '';
  const name = $('space-name');
  if (name) name.textContent = space.name;
  slideToSpace(space.id);
  $('pinned').replaceChildren(...space.pinned.map((t) => tabRow(t, space)));
  $('tabs').replaceChildren(...space.tabs.map((t) => tabRow(t, space)));
  renderSpaces();
  renderPanel();
  renderDownloads();
}

// ---- controls ----

$('back').onclick = () => send('command', { name: 'back' });
$('forward').onclick = () => send('command', { name: 'forward' });
$('reload').onclick = () => send('command', { name: 'reload' });
$('urlbox').onclick = () => send('command', { name: 'editUrl' });
$('newtab').onclick = () => send('command', { name: 'newTab' });
$('add-space').onclick = () => send('command', { name: 'newSpace' });
$('toggle-sidebar').onclick = () => send('command', { name: 'toggleSidebar' });
$('archive-btn').onclick = () => { panel = panel === 'archive' ? null : 'archive'; render(); };

// The archive folds away by itself: once the pointer has left the sidebar for a moment,
// or the space changes, the tabs come back. No button to press to get out of it.
let archiveTimer = 0;
$('sidebar').addEventListener('mouseleave', () => {
  clearTimeout(archiveTimer);
  if (panel === 'archive') archiveTimer = setTimeout(() => { if (panel === 'archive') closePanel(); }, 450);
});
$('sidebar').addEventListener('mouseenter', () => clearTimeout(archiveTimer));
let panelSpaceId = null;
$('settings-btn').onclick = () => { panel = panel === 'settings' ? null : 'settings'; render(); };
$('space-head').oncontextmenu = (e) => { e.preventDefault(); send('spaceMenu', { spaceId: model.space.id }); };
$('space-head').ondblclick = () => startRename(model.space.id);

function startRename(spaceId) {
  if (!model || spaceId !== model.space.id) return;
  const head = $('space-head');
  const input = el('input', { value: model.space.name });
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    if (save) send('renameSpace', { spaceId, name: input.value });
    head.replaceChildren(el('span', { id: 'space-name', text: save && input.value.trim() ? input.value.trim() : model.space.name }));
    lastKey = '';
    render();
  };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  };
  input.onblur = () => finish(true);
  head.replaceChildren(input);
  input.focus();
  input.select();
}

// Dragging the sidebar's right edge changes its width.
$('resize').addEventListener('pointerdown', (e) => {
  const handle = e.currentTarget;
  handle.setPointerCapture(e.pointerId);
  let width = model.settings.sidebarWidth;
  const move = (ev) => {
    width = Math.max(180, Math.min(480, ev.clientX));
    document.documentElement.style.setProperty('--w', width + 'px');
  };
  const up = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    send('setSetting', { key: 'sidebarWidth', value: width });
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
});

let toastTimer = null;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2500);
}

// Keep the top bar clear of Windows' own minimise, maximise and close buttons.
function fitControls() {
  const wco = navigator.windowControlsOverlay;
  if (!wco || !wco.visible) return;
  const r = wco.getTitlebarAreaRect();
  const width = Math.max(0, window.innerWidth - (r.x + r.width));
  document.documentElement.style.setProperty('--controls', width + 'px');
}
if (navigator.windowControlsOverlay) navigator.windowControlsOverlay.addEventListener('geometrychange', fitControls);
window.addEventListener('resize', fitControls);
fitControls();

document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender) render(); }, 0));

// ---- the left edge, as in Dot: with the sidebar hidden, resting the pointer at the
// window's left edge brings the sidebar in over the page; leaving it lets it go. ----

// Dot's drawer, copied: the same timings and the same transition (sidebar.css).
const PEEK = new URLSearchParams(location.search).has('peek');
const CLOSE_AFTER = 320; // Dot's closeRailSoon
const SLIDE = 220; // the transition in sidebar.css
let peekTimer = 0;
if (PEEK) {
  document.body.classList.add('peek');
  const body = document.body;
  const setDrawer = (open) => {
    clearTimeout(peekTimer);
    body.classList.toggle('drawer-open', open);
    // Once it has slid out, the view leaves the window so the page gets its clicks back.
    if (!open) peekTimer = setTimeout(() => send('peek', { open: false }), SLIDE + 30);
  };
  // A moment after the view is in the window, so the slide starts from off-screen.
  window.browser.on('peek-open', () => setTimeout(() => setDrawer(true), 20));
  body.addEventListener('mouseleave', () => { clearTimeout(peekTimer); peekTimer = setTimeout(() => setDrawer(false), CLOSE_AFTER); });
  // Back in before it is gone: it stays, or turns round mid-slide.
  body.addEventListener('mouseenter', () => setDrawer(true));
} else {
  // A short dwell, so a pointer passing over the edge does not open it.
  $('edge').addEventListener('mouseenter', () => { clearTimeout(peekTimer); peekTimer = setTimeout(() => send('peek', { open: true }), 90); });
  $('edge').addEventListener('mouseleave', () => clearTimeout(peekTimer));
  $('edge').addEventListener('click', () => send('peek', { open: true }));
}

// ---- spaces on a slide, as in Arc: a sideways swipe on the sidebar (two fingers on
// the touchpad) goes to the next or previous space, and the tabs slide with it ----

// The spaces in the order the chips and number keys use: areas in order, Home last.
const spaceOrder = () => [...model.spaces].sort((x, y) => (x.number || 99) - (y.number || 99)).map((s) => s.id);

let shownSpaceId = null;
function slideToSpace(spaceId) {
  const before = shownSpaceId;
  shownSpaceId = spaceId;
  if (!before || before === spaceId) return;
  const ids = spaceOrder();
  const forward = ids.indexOf(spaceId) > ids.indexOf(before);
  const lists = $('lists');
  lists.classList.remove('slide-from-right', 'slide-from-left');
  lists.style.transform = '';
  void lists.offsetWidth;
  lists.classList.add(forward ? 'slide-from-right' : 'slide-from-left');
}

const SWIPE = 70; // sideways travel that switches the space
let swipe = 0;
let swipeQuiet = 0;
let swipeLocked = false; // one switch per swipe, however long the touchpad keeps coaxing
$('sidebar').addEventListener('wheel', (e) => {
  if (!model || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
  e.preventDefault();
  clearTimeout(swipeQuiet);
  swipeQuiet = setTimeout(() => {
    swipe = 0;
    swipeLocked = false;
    const lists = $('lists');
    lists.style.transition = 'transform 200ms ease';
    lists.style.transform = '';
    setTimeout(() => { lists.style.transition = ''; }, 220);
  }, 180);
  if (swipeLocked) return;
  swipe += e.deltaX;
  const ids = spaceOrder();
  const i = ids.indexOf(model.space.id);
  const next = swipe > 0 ? ids[i + 1] : ids[i - 1];
  // Follows the fingers a little, and resists where there is no space to go to.
  $('lists').style.transform = `translateX(${(-swipe * (next ? 0.35 : 0.1)).toFixed(1)}px)`;
  if (next && Math.abs(swipe) >= SWIPE) {
    swipeLocked = true;
    send('switchSpace', { spaceId: next });
  }
}, { passive: false });

window.browser.on('state', (m) => { model = m; render(); });
window.browser.on('toast', toast);
window.browser.on('rename-space', (spaceId) => setTimeout(() => startRename(spaceId), 30));
window.browser.initial().then((m) => { if (!model) { model = m; render(); } });
