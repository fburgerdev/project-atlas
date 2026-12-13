'use strict';
// The Electron main process: one window whose base page is the sidebar,
// one WebContentsView per loaded tab placed right of it, and an overlay view
// for the command bar and the find bar.

const { app, BrowserWindow, WebContentsView, ipcMain, session, Menu, clipboard, shell, dialog, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const S = require('./state');
const H = require('./history');
const {sensitive,forget,portableHistory}=require('./privacy');
const { resolveInput, searchUrl } = require('./url');
const { suggest } = require('./suggest');
const { shortcutFor } = require('./shortcuts');
const { PasswordStore } = require('./passwords');
const { AtlasSync, DEFAULT_URL: ATLAS_URL } = require('./datasync');
const { createLogins } = require('./logins');
const { importDia } = require('./dia');
const { startHestiaControl } = require('./hestia-control');

const GAP = 8;
const TOP = 40; // the top bar, as tall as Windows' own window buttons
const RADIUS = 10;
const RAIL = '#171924';
const FRAME_TINT = 0.3; // how much of the space's colour the frame takes, as in sidebar.css

// The frame colour, as Arc does: the space's colour laid over the rail. Matches
// sidebar.css's color-mix, so Windows' own buttons sit on the same colour.
function frameColor(space) {
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [a, b] = [hex(space), hex(RAIL)];
  return '#' + a.map((v, i) => Math.round(v * FRAME_TINT + b[i] * (1 - FRAME_TINT)).toString(16).padStart(2, '0')).join('');
}
const RENDERER = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, '..', 'preload.js');
const TAB_PRELOAD = path.join(__dirname, '..', 'tab-preload.js');
const SYNC_MS = 3 * 60 * 1000;
const ARCHIVE_CHECK_MS = 10 * 60 * 1000;
// Test runs (scripts/smoke.js, scripts/sitecheck.js) keep the window hidden, so they do
// not pop up on Florian's screen while he works.
const HEADLESS = !!(process.env.APP_BROWSER_OWNERSHIP_TEST || process.env.APP_BROWSER_SMOKE || process.env.APP_BROWSER_SITECHECK);

let win = null;
let overlay = null; // WebContentsView for the command bar and find bar
let overlayMode = null; // null | 'command' | 'find' | 'save-password' | 'passwords'
let peekView = null; // the sidebar brought in over the page from the left edge
let peeking = false;
let frame = '';
let store; // saved logins
let sync; // the data, synced with Atlas
let hestiaControl;
let logins; // saving and filling logins
let state;
let history;
// Whether the sidebar is hidden (shown only from the left edge) is a saved setting.
const sidebarHidden = () => !!(state && state.settings.sidebarHidden);
const readOnly = () => state.activeSpaceId === 'hestia';
const ownedByHestia = (id) => S.spaceOfTab(state, id)?.id === 'hestia';
let inputShield;
let nativeMenu;
let fullscreenTabId = null;
const views = new Map(); // tabId -> WebContentsView
const attached = new Set();
const loading = new Set();
const audible = new Set();
const downloads = [];
const permissionAnswers = new Map(); // "origin|permission" -> boolean

// ---------- saving ----------

// Everything about Florian lives in one folder, the working copy that is synced with Atlas
// (see datasync.js); Chromium's own profile (cookies, cache) stays beside it, on this device only.
// The folder's old .git (from when it was pushed to app-browser-data) is left alone and unused.
const dataDir = () => path.join(app.getPath('userData'), 'data');
const dataFile = (name) => path.join(dataDir(), name);

// The first version kept its files in the profile folder itself.
function moveOldFiles() {
  fs.mkdirSync(dataDir(), { recursive: true });
  for (const name of ['state.json', 'history.json']) {
    const old = path.join(app.getPath('userData'), name);
    if (fs.existsSync(old) && !fs.existsSync(dataFile(name))) fs.renameSync(old, dataFile(name));
  }
}

function readJson(name) {
  try {
    return JSON.parse(fs.readFileSync(dataFile(name), 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(name, data) {
  const file = dataFile(name);
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 1)); // one value a line: small diffs on GitHub
  fs.renameSync(file + '.tmp', file);
}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 500);
}

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!state) return;
  try {
    if (win && !win.isDestroyed()) {
      state.window = { bounds: win.getNormalBounds(), maximized: win.isMaximized() };
    }
    writeJson('state.json', S.serialize(state));
    writeJson('history.json', history);
    if (sync) sync.notice();
  } catch (err) {
    console.error('save failed', err);
  }
}

// ---------- syncing with Atlas ----------

// Where Atlas is: the setting atlasUrl (the laptop's own Atlas by default). A test profile
// (APP_BROWSER_DATA) does not sync unless APP_BROWSER_ATLAS names an Atlas.
function atlasUrl() {
  if (process.env.APP_BROWSER_ATLAS) return process.env.APP_BROWSER_ATLAS;
  if (process.env.APP_BROWSER_DATA) return '';
  return (state && state.settings.atlasUrl) || ATLAS_URL;
}

// The logins go to Atlas as they are on disk, age-encrypted; they are never decrypted for it.
let loginsCache = null;
function loginsItem() {
  try {
    const st = fs.statSync(dataFile('logins.age'));
    if (!loginsCache || loginsCache.mtime !== st.mtimeMs || loginsCache.size !== st.size) {
      loginsCache = { mtime: st.mtimeMs, size: st.size, age: fs.readFileSync(dataFile('logins.age')).toString('base64') };
    }
    return { age: loginsCache.age };
  } catch {
    return null;
  }
}

function sharedItems() {
  const { items } = S.splitState(state);
  const lg = loginsItem();
  if (lg) items['logins/main'] = lg;
  return items;
}

function deviceFiles() {
  return { 'session.json': S.splitState(state).session, 'history.json': portableHistory(history) };
}

// Versions from Atlas that won: spaces and settings go into the model, the logins onto disk.
function applyTaken(taken) {
  const { items, session } = S.splitState(state);
  let model = false;
  for (const [key, data] of Object.entries(taken)) {
    if (key === 'logins/main') {
      if (data && typeof data.age === 'string') {
        const file = dataFile('logins.age');
        fs.writeFileSync(file + '.tmp', Buffer.from(data.age, 'base64'));
        fs.renameSync(file + '.tmp', file);
        if (store) store.load().then(changed);
      }
      continue;
    }
    model = true;
    if (data === null) delete items[key];
    else items[key] = data;
  }
  if (!model) return;
  const next = S.joinState(items, session);
  for (const id of S.orderedTabs(S.getSpace(state, 'hestia'))) {
    if (S.spaceOfTab(next, id)?.id !== 'hestia') hestiaControl?.revoke(id);
  }
  state = next;
  for (const id of [...views.keys()]) if (!state.tabs[id]) destroyView(id);
  saveNow();
  if (win) afterSwitch();
}

// ---------- pushing changes to the sidebar ----------

let pushPending = false;
function changed() {
  scheduleSave();
  if (pushPending) return;
  pushPending = true;
  setImmediate(() => {
    pushPending = false;
    if (!win || win.isDestroyed()) return;
    layout();
    const model = viewModel();
    win.webContents.send('state', model);
    if (peekView) peekView.webContents.send('state', model);
    const color = frameColor(S.activeSpace(state).color);
    if (color !== frame) {
      frame = color;
      win.setBackgroundColor(color);
      if (win.setTitleBarOverlay) win.setTitleBarOverlay({ color, symbolColor: '#dfe1ee', height: TOP });
    }
  });
}

function tabModel(id) {
  const tab = state.tabs[id];
  return {
    id,
    title: tab.title || tab.url,
    url: tab.url,
    favicon: tab.favicon || null,
    legacySpace: tab.legacySpace || null,
    pinned: !!tab.pinnedUrl,
    loaded: views.has(id),
    loading: loading.has(id),
    audible: audible.has(id),
  };
}

function viewModel() {
  const space = S.activeSpace(state);
  const wc = activeContents();
  const activeTab = state.tabs[space.activeTabId];
  return {
    readOnly: readOnly(),
    spaces: (() => { const numbers = S.spaceNumbers(state); return state.spaces.map((s) => ({ id: s.id, name: s.name, color: s.color, number: numbers.get(s.id) || null })); })(),
    space: {
      id: space.id,
      name: space.name,
      color: space.color,
      pinned: space.pinned.map(tabModel),
      tabs: space.tabs.map(tabModel),
      activeTabId: space.activeTabId,
      split: space.split,
    },
    nav: {
      url: activeTab ? activeTab.url : '',
      title: activeTab ? activeTab.title : '',
      loading: !!(activeTab && loading.has(activeTab.id)),
      canGoBack: !!(wc && wc.navigationHistory.canGoBack()),
      canGoForward: !!(wc && wc.navigationHistory.canGoForward()),
    },
    archive: state.archive.slice(0, 200),
    settings: state.settings,
    sidebarHidden: sidebarHidden(),
    downloads: downloads.slice(0, 5),
    maximized: !!(win && win.isMaximized()),
    colors: S.COLORS,
    sync: sync ? { ...sync.status } : null,
    logins: store ? store.status() : null,
  };
}

// ---------- tab views ----------

function activeContents() {
  const space = S.activeSpace(state);
  const view = space.activeTabId && views.get(space.activeTabId);
  return view ? view.webContents : null;
}

function ensureView(tabId) {
  let view = views.get(tabId);
  if (view) return view;
  const tab = state.tabs[tabId];
  view = new WebContentsView({
    webPreferences: { preload: TAB_PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true, backgroundThrottling: !HEADLESS },
  });
  view.setBackgroundColor('#ffffff');
  view.setBorderRadius(RADIUS);
  views.set(tabId, view);
  wireContents(tabId, view.webContents);
  view.webContents.loadURL(tab.url).catch(() => {});
  return view;
}

function destroyView(tabId) {
  hestiaControl?.revoke(tabId);
  const view = views.get(tabId);
  if (!view) return;
  if (attached.has(tabId)) win.contentView.removeChildView(view);
  attached.delete(tabId);
  views.delete(tabId);
  loading.delete(tabId);
  audible.delete(tabId);
  if (fullscreenTabId === tabId) fullscreenTabId = null;
  if (!view.webContents.isDestroyed()) view.webContents.close();
}

function layout() {
  if (!win || win.isDestroyed()) return;
  const [w, h] = win.getContentSize();
  let visible = S.visibleTabs(state);
  if (fullscreenTabId && visible.includes(fullscreenTabId)) visible = [fullscreenTabId];

  for (const id of [...attached]) {
    if (!visible.includes(id)) {
      win.contentView.removeChildView(views.get(id));
      attached.delete(id);
    }
  }

  const full = !!fullscreenTabId && visible[0] === fullscreenTabId;
  const left = full ? 0 : sidebarHidden() ? GAP : state.settings.sidebarWidth;
  const top = full ? 0 : TOP;
  const width = Math.max(100, w - left - (full ? 0 : GAP));
  const height = Math.max(100, h - top - (full ? 0 : GAP));
  const colWidth = visible.length === 2 ? Math.floor((width - GAP) / 2) : width;

  visible.forEach((id, i) => {
    const view = ensureView(id);
    view.setBorderRadius(full ? 0 : RADIUS);
    view.setBounds({ x: left + i * (colWidth + GAP), y: top, width: i === 1 ? width - colWidth - GAP : colWidth, height });
    if (!attached.has(id)) {
      win.contentView.addChildView(view);
      attached.add(id);
    }
  });

  // A separate native surface receives pointer, wheel, touch, drag and IME input
  // over the live page, including cross-origin child frames and embedded PDFs.
  if (readOnly() && visible.length) {
    if (!inputShield) {
      inputShield = new WebContentsView({ webPreferences: { sandbox: true } });
      inputShield.setBackgroundColor('#00000000');
      inputShield.webContents.on('will-navigate', (event) => event.preventDefault());
      inputShield.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      inputShield.webContents.on('before-input-event', onInput);
      inputShield.webContents.loadURL('about:blank');
    }
    inputShield.setBounds({ x: left, y: top, width, height });
    win.contentView.addChildView(inputShield);
  } else if (inputShield && win.contentView.children.includes(inputShield)) {
    win.contentView.removeChildView(inputShield);
  }

  if (peeking && sidebarHidden() && !full) {
    ensurePeek().setBounds({ x: 0, y: 0, width: state.settings.sidebarWidth, height: h });
    win.contentView.addChildView(peekView); // on top of the tabs
  } else if (peekView && peeking) {
    peeking = false;
    win.contentView.removeChildView(peekView);
  }

  if (overlay && overlayMode) {
    if (overlayMode === 'find') {
      const fw = 360;
      overlay.setBounds({ x: left + width - fw - 12, y: top + 10, width: fw, height: 48 });
    } else if (overlayMode === 'save-password') {
      const fw = 380;
      overlay.setBounds({ x: left + width - fw - 12, y: top + 10, width: fw, height: 132 });
    } else {
      overlay.setBounds({ x: 0, y: 0, width: w, height: h });
    }
    win.contentView.addChildView(overlay); // re-adding puts it on top
  }
}

function focusActive() {
  const wc = activeContents();
  if (overlayMode) return;
  if (readOnly()) win.webContents.focus();
  else if (wc) wc.focus();
}

function wireContents(tabId, wc) {
  const isCurrent = () => views.get(tabId) && views.get(tabId).webContents === wc;

  wc.on('page-title-updated', (_e, title) => {
    if (!isCurrent()) return;
    S.updateTab(state, tabId, { title });
    H.setTitle(history, wc.getURL(), title);
    changed();
  });
  wc.on('page-favicon-updated', (_e, favicons) => {
    const icon = favicons.find((f) => f && f !== 'data:,');
    if (!isCurrent() || !icon) return;
    S.updateTab(state, tabId, { favicon: icon });
    changed();
  });
  const protect=(event,url,...args)=>{
    if (!isCurrent() || !sensitive(url) || (args.length && args[1]===false)) return;
    event.preventDefault();
    if (!ownedByHestia(tabId)) privateWindow(url);
  };
  wc.on('will-navigate',protect);
  wc.on('will-redirect',protect);
  const navigated = (url) => {
    if (!isCurrent() || url.startsWith('data:')) return;
    S.updateTab(state, tabId, { url });
    H.addVisit(history, url, wc.getTitle());
    changed();
  };
  wc.on('did-navigate', (_e, url) => navigated(url));
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => isMainFrame && navigated(url));
  wc.on('did-start-loading', () => {
    loading.add(tabId);
    changed();
  });
  wc.on('did-stop-loading', () => {
    loading.delete(tabId);
    changed();
  });
  wc.on('audio-state-changed', (e) => {
    if (e.audible) audible.add(tabId);
    else audible.delete(tabId);
    changed();
  });
  wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3: aborted, e.g. a download
    wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(errorPage(url, description))).catch(() => {});
  });
  wc.on('enter-html-full-screen', () => {
    fullscreenTabId = tabId;
    win.setFullScreen(true);
    changed();
  });
  wc.on('leave-html-full-screen', () => {
    fullscreenTabId = null;
    win.setFullScreen(false);
    changed();
  });
  wc.on('found-in-page', (_e, result) => {
    if (overlay && overlayMode === 'find') overlay.webContents.send('found', result);
  });
  wc.on('focus', () => {
    if (ownedByHestia(tabId) && win && !win.isDestroyed()) win.webContents.focus();
  });
  wc.on('before-input-event', (event, input) => {
    if (ownedByHestia(tabId)) event.preventDefault();
    onInput(event, input);
  });
  wc.on('before-mouse-event', (event) => { if (ownedByHestia(tabId)) event.preventDefault(); });
  wc.on('context-menu', (_e, params) => {
    if (!ownedByHestia(tabId)) showMenu(pageMenu(tabId, wc, params));
  });
  wc.setWindowOpenHandler(({ url, disposition }) => {
    if (ownedByHestia(tabId)) return { action: 'deny' };
    if (disposition === 'new-window') {
      // a real popup (sign-in windows and the like) keeps its opener
      return { action: 'allow', overrideBrowserWindowOptions: { width: 560, height: 720, autoHideMenuBar: true } };
    }
    openTab(url, { background: disposition === 'background-tab', afterTabId: tabId });
    return { action: 'deny' };
  });
}

function errorPage(url, description) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return `<!doctype html><title>Could not load</title><body style="font:15px system-ui;padding:48px;color:#333">
<h2 style="font-weight:600">This page did not load</h2><p>${esc(url)}</p><p style="color:#888">${esc(description)}</p>
<p style="color:#888">Ctrl+R tries again.</p></body>`;
}

// ---------- commands ----------

const privateWindows=new Set();
function privateWindow(url) {
  if (!/^https?:\/\//i.test(url)) return;
  const popup=new BrowserWindow({title:'Private browsing',autoHideMenuBar:true,
    webPreferences:{partition:'private-'+require('node:crypto').randomUUID(),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  privateWindows.add(popup);
  popup.on('closed',()=>privateWindows.delete(popup));
  popup.on('page-title-updated',e=>e.preventDefault());
  popup.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  popup.webContents.session.setPermissionRequestHandler((_wc,_permission,done)=>done(false));
  popup.loadURL(url).catch(()=>popup.setTitle('Private page unavailable'));
}
function openTab(url, opts = {}) {
  if (sensitive(url)) {privateWindow(url);return;}
  const tab = S.openTab(state, url, opts);
  if (!opts.background) {
    ensureView(tab.id);
    afterSwitch();
  }
  changed();
  return tab;
}

function activateTab(tabId) {
  if (!state.tabs[tabId]) return;
  S.activateTab(state, tabId);
  afterSwitch();
}

function afterSwitch() {
  nativeMenu?.closePopup(win);
  if (readOnly()) closeOverlay();
  layout();
  changed();
  setImmediate(focusActive);
}

function closeTab(tabId) {
  if (!tabId || !state.tabs[tabId]) return;
  S.closeTab(state, tabId);
  destroyView(tabId);
  afterSwitch();
}

function cycleTab(step) {
  const space = S.activeSpace(state);
  const list = S.orderedTabs(space);
  if (!list.length) return;
  const i = list.indexOf(space.activeTabId);
  activateTab(list[(i + step + list.length) % list.length]);
}

function toggleSplit() {
  const space = S.activeSpace(state);
  if (space.split) {
    S.clearSplit(state, space.id);
  } else {
    const list = S.orderedTabs(space);
    const other = list.includes(space.previousTabId) ? space.previousTabId : list.find((id) => id !== space.activeTabId);
    if (space.activeTabId && other) S.setSplit(state, space.activeTabId, other);
  }
  afterSwitch();
}

function switchSpace(id) {
  S.switchSpace(state, id);
  afterSwitch();
}

function zoom(step) {
  const wc = activeContents();
  if (!wc) return;
  wc.setZoomLevel(step === 0 ? 0 : wc.getZoomLevel() + step * 0.5);
}

function reload() {
  const space = S.activeSpace(state);
  const wc = activeContents();
  const tab = state.tabs[space.activeTabId];
  if (!wc || !tab) return;
  if (wc.getURL().startsWith('data:')) wc.loadURL(tab.url).catch(() => {});
  else wc.reload();
}

const viewingCommands = new Set(['nextTab', 'prevTab', 'copyUrl', 'lastSpace', 'space1', 'space2', 'space9', 'toggleSidebar', 'fullscreen']);
function runCommand(name) {
  if (readOnly() && !viewingCommands.has(name)) return;
  const space = S.activeSpace(state);
  const wc = activeContents();
  switch (name) {
    case 'newTab': return openOverlay('command', { target: 'new', text: '' });
    case 'editUrl': {
      const tab = state.tabs[space.activeTabId];
      return openOverlay('command', { target: tab ? 'current' : 'new', text: tab ? tab.url : '' });
    }
    case 'closeTab': return closeTab(space.activeTabId);
    case 'reopenClosed': {
      if (S.reopenLastClosed(state)) afterSwitch();
      return;
    }
    case 'togglePin': {
      const id = space.activeTabId;
      if (!id) return;
      if (S.isPinned(state, id)) S.unpinTab(state, id);
      else S.pinTab(state, id);
      return changed();
    }
    case 'toggleSidebar':
      state.settings.sidebarHidden = !sidebarHidden();
      setPeek(false);
      return changed();
    case 'toggleSplit': return toggleSplit();
    case 'nextTab': return cycleTab(1);
    case 'prevTab': return cycleTab(-1);
    case 'copyUrl': {
      const tab = state.tabs[space.activeTabId];
      if (tab) {
        clipboard.writeText(tab.url);
        win.webContents.send('toast', 'Link copied');
      }
      return;
    }
    case 'reload': return reload();
    case 'back': return wc && wc.navigationHistory.canGoBack() && wc.navigationHistory.goBack();
    case 'forward': return wc && wc.navigationHistory.canGoForward() && wc.navigationHistory.goForward();
    case 'find': return wc && openOverlay('find', {});
    case 'zoomIn': return zoom(1);
    case 'zoomOut': return zoom(-1);
    case 'zoomReset': return zoom(0);
    case 'devTools': return wc && wc.toggleDevTools();
    case 'passwords': return openOverlay('passwords', {});
    case 'fullscreen': return win.setFullScreen(!win.isFullScreen());
    case 'lastSpace':
      S.toggleLastSpace(state);
      return afterSwitch();
    default:
      if (/^space[1-9]$/.test(name)) {
        const target = S.spaceForNumber(state, Number(name.slice(5)));
        if (target) switchSpace(target.id);
      }
  }
}

function onInput(event, input) {
  const name = shortcutFor(input);
  if (!name) return;
  event.preventDefault();
  runCommand(name);
}

// ---------- the peeking sidebar ----------

function ensurePeek() {
  if (peekView) return peekView;
  peekView = new WebContentsView({ webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, backgroundThrottling: !HEADLESS } });
  peekView.setBackgroundColor('#00000000');
  peekView.webContents.on('before-input-event', (e, input) => onInput(e, input));
  peekView.webContents.loadFile(path.join(RENDERER, 'index.html'), { query: { peek: '1' } });
  peekView.webContents.once('did-finish-load', () => peekView.webContents.send('state', viewModel()));
  return peekView;
}

function setPeek(open) {
  if (open && !sidebarHidden()) return;
  if (open === peeking) return;
  peeking = open;
  if (open) {
    layout();
    const wc = peekView.webContents;
    if (wc.isLoading()) wc.once('did-finish-load', () => wc.send('peek-open'));
    else wc.send('peek-open');
  } else if (peekView) {
    win.contentView.removeChildView(peekView);
    focusActive();
  }
}

// ---------- the overlay: command bar and find bar ----------

function ensureOverlay() {
  if (overlay) return overlay;
  overlay = new WebContentsView({ webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, backgroundThrottling: !HEADLESS } });
  overlay.setBackgroundColor('#00000000');
  overlay.webContents.on('before-input-event', (e, input) => onInput(e, input));
  overlay.webContents.loadFile(path.join(RENDERER, 'overlay.html'));
  return overlay;
}

function openOverlay(mode, data) {
  if (readOnly()) return;
  ensureOverlay();
  overlayMode = mode;
  layout();
  const send = () => {
    overlay.webContents.send('open', { mode, color: S.activeSpace(state).color, ...data });
    overlay.webContents.focus();
  };
  if (overlay.webContents.isLoading()) overlay.webContents.once('did-finish-load', send);
  else send();
}

function closeOverlay() {
  if (!overlay || !overlayMode) return;
  if (overlayMode === 'find') {
    const wc = activeContents();
    if (wc) wc.stopFindInPage('keepSelection');
  }
  overlayMode = null;
  win.contentView.removeChildView(overlay);
  focusActive();
}

function suggestionsFor(text) {
  const tabs = Object.values(state.tabs).filter((t) => S.spaceOfTab(state, t.id));
  const spaces = state.spaces.filter((s) => s.id !== state.activeSpaceId);
  return suggest(text, { tabs, history, archive: state.archive, spaces, engine: state.settings.searchEngine });
}

function chooseSuggestion(item, target) {
  closeOverlay();
  if (!item) return;
  if (item.kind === 'tab' && item.tabId && state.tabs[item.tabId]) return activateTab(item.tabId);
  if (item.kind === 'space' && item.spaceId) return switchSpace(item.spaceId);
  const wc = activeContents();
  if (sensitive(item.url)) return privateWindow(item.url);
  if (target === 'current' && wc) {
    wc.loadURL(item.url).catch(() => {});
    return;
  }
  openTab(item.url);
}

// ---------- menus ----------

function showMenu(menu) {
  nativeMenu = menu;
  menu.popup({ window: win, callback: () => { if (nativeMenu === menu) nativeMenu = null; } });
}

function pageMenu(tabId, wc, p) {
  const items = [];
  const sep = () => items.length && items[items.length - 1].type !== 'separator' && items.push({ type: 'separator' });
  if (p.linkURL) {
    items.push({ label: 'Open link in new tab', click: () => openTab(p.linkURL, { background: true, afterTabId: tabId }) });
    items.push({ label: 'Open link in split view', click: () => {
      const tab = openTab(p.linkURL, { background: true, afterTabId: tabId });
      if (!tab) return;
      S.setSplit(state, tabId, tab.id);
      afterSwitch();
    } });
    items.push({ label: 'Copy link', click: () => clipboard.writeText(p.linkURL) });
    sep();
  }
  if (p.mediaType === 'image' && p.srcURL) {
    items.push({ label: 'Open image in new tab', click: () => openTab(p.srcURL, { background: true, afterTabId: tabId }) });
    items.push({ label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) });
    items.push({ label: 'Save image', click: () => wc.downloadURL(p.srcURL) });
    sep();
  }
  if (p.isEditable) {
    for (const item of logins.menuItems(wc, p.frameURL || wc.getURL())) items.push(item);
    if (items.length) items.push({ type: 'separator' });
    for (const s of (p.dictionarySuggestions || []).slice(0, 4)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
    sep();
    items.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'selectAll' });
    sep();
  } else if (p.selectionText && p.selectionText.trim()) {
    const text = p.selectionText.trim();
    const short = text.length > 30 ? text.slice(0, 30) + '…' : text;
    items.push({ role: 'copy' });
    items.push({ label: `Search for "${short}"`, click: () => openTab(searchUrl(text, state.settings.searchEngine), { afterTabId: tabId }) });
    sep();
  }
  if (!p.linkURL && !p.isEditable && !p.selectionText) {
    items.push({ label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() });
    items.push({ label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() });
    items.push({ label: 'Reload', click: () => wc.reload() });
    items.push({ label: 'Copy page link', click: () => clipboard.writeText(wc.getURL()) });
    items.push({ label: 'Open in Edge', click: () => openInEdge(wc.getURL()) });
    sep();
  }
  items.push({ label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) });
  return Menu.buildFromTemplate(items);
}

// For the odd site that refuses this browser: the same page in Microsoft Edge.
function openInEdge(url) {
  if (/^https?:/i.test(url)) shell.openExternal('microsoft-edge:' + url).catch(() => {});
}

function tabMenu(tabId) {
  const space = S.spaceOfTab(state, tabId);
  const tab = state.tabs[tabId];
  if (!space || !tab || ownedByHestia(tabId)) return;
  const pinned = !!tab.pinnedUrl;
  const inSplit = space.split && (space.split.left === tabId || space.split.right === tabId);
  const items = [
    { label: pinned ? 'Unpin' : 'Pin', click: () => { pinned ? S.unpinTab(state, tabId) : S.pinTab(state, tabId); changed(); } },
  ];
  if (/^https?:/i.test(tab.url)) items.push({label:'Move to private window and forget this visit',click:()=>{
    if (!state.tabs[tabId] || ownedByHestia(tabId)) return;
    const url=tab.url;
    privateWindow(url);
    if (pinned && tab.pinnedUrl===url) S.unpinTab(state,tabId);
    closeTab(tabId);
    forget(history,state.archive,url);
    saveNow();
  }});
  if (inSplit) items.push({ label: 'Leave split view', click: () => { S.clearSplit(state, space.id); afterSwitch(); } });
  else if (space.activeTabId && space.activeTabId !== tabId) {
    items.push({ label: 'Split with current tab', click: () => { S.setSplit(state, space.activeTabId, tabId); afterSwitch(); } });
  }
  if (pinned) {
    items.push({ label: 'Keep this page as the pinned page', click: () => { S.repinHere(state, tabId); changed(); } });
    items.push({ label: 'Go back to the pinned page', click: () => { closeTab(tabId); } });
  }
  items.push({ label: 'Duplicate', click: () => openTab(tab.url, { afterTabId: tabId, spaceId: space.id }) });
  items.push({ label: 'Copy link', click: () => clipboard.writeText(tab.url) });
  items.push({ label: 'Open in Edge', click: () => openInEdge(tab.url) });
  items.push({ label: 'Hand off to Hestia', click: () => handoffTab(tabId) });
  items.push({ type: 'separator' });
  if (views.has(tabId) && pinned) items.push({ label: 'Unload', click: () => { destroyView(tabId); changed(); } });
  items.push({ label: pinned ? 'Close (back to pinned page)' : 'Close', click: () => closeTab(tabId) });
  if (!pinned) {
    const below = space.tabs.slice(space.tabs.indexOf(tabId) + 1);
    if (below.length) items.push({ label: `Close ${below.length} tab${below.length > 1 ? 's' : ''} below`, click: () => below.forEach(closeTab) });
  }
  showMenu(Menu.buildFromTemplate(items));
}

function handoffTab(tabId) {
  if (S.spaceOfTab(state, tabId) !== S.activeSpace(state)) return;
  const wc = views.get(tabId)?.webContents;
  if (wc?.isDevToolsOpened()) wc.closeDevTools();
  if (wc && !readOnly()) wc.executeJavaScript('document.exitPointerLock()').catch(() => {});
  if (fullscreenTabId) win.setFullScreen(false);
  closeOverlay();
  if (ownedByHestia(tabId)) hestiaControl?.revoke(tabId);
  S.handoffTab(state, tabId);
  afterSwitch();
}

// ---------- messages from the sidebar and the overlay ----------

const actions = {
  activateTab: ({ tabId }) => activateTab(tabId),
  closeTab: ({ tabId }) => closeTab(tabId),
  tabMenu: ({ tabId }) => tabMenu(tabId),
  handoffTab: ({ tabId }) => handoffTab(tabId),
  moveTab: ({ tabId, spaceId, list, index }) => {
    if (spaceId !== 'home' || ownedByHestia(tabId)) return;
    S.moveTab(state, tabId, { spaceId, list, index });
    afterSwitch();
  },
  switchSpace: ({ spaceId }) => switchSpace(spaceId),
  command: ({ name }) => runCommand(name),
  restoreArchived: ({ index }) => { if (S.restoreArchived(state, index)) afterSwitch(); },
  clearArchive: () => { state.archive = []; changed(); },
  setSetting: ({ key, value }) => {
    if (!(key in S.DEFAULT_SETTINGS)) return;
    if (key === 'sidebarWidth') value = Math.max(180, Math.min(480, Math.round(Number(value) || 260)));
    if (key === 'archiveAfterHours') value = Math.max(0, Number(value) || 0);
    if (key === 'searchEngine' && !String(value).includes('%s')) return;
    if (key === 'atlasUrl' && !/^https?:\/\/[^\s/]+/i.test(String(value))) return;
    state.settings[key] = value;
    changed();
  },
  openDownload: ({ index }) => { const d = downloads[index]; if (d && d.path) shell.showItemInFolder(d.path); },
  window: ({ op }) => {
    if (op === 'minimize') win.minimize();
    else if (op === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
    else if (op === 'close') win.close();
  },
  overlayClose: () => closeOverlay(),
  peek: ({ open }) => setPeek(!!open),
  syncNow: async () => { saveNow(); await sync.sync(); changed(); },
  importDia: async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Import spaces from a Dia export (Markdown)',
      filters: [{ name: 'Markdown', extensions: ['md', 'txt'] }],
      properties: ['openFile'],
    });
    if (canceled || !filePaths[0]) return;
    const c = importDia(state, fs.readFileSync(filePaths[0], 'utf8'));
    changed();
    win.webContents.send('toast', `Imported into Home: ${c.pinned} pinned and ${c.tabs} tabs`);
  },
  overlayChoose: ({ item, target }) => chooseSuggestion(item, target),
  find: ({ text, forward, findNext }) => {
    const wc = activeContents();
    if (!wc) return;
    if (!text) return wc.stopFindInPage('clearSelection');
    wc.findInPage(text, { forward: forward !== false, findNext: !!findNext });
  },
};

const viewingActions = new Set(['command', 'activateTab', 'switchSpace', 'handoffTab', 'window', 'peek', 'overlayClose']);
ipcMain.on('action', (_e, type, payload = {}) => {
  if (![win?.webContents, overlay?.webContents, peekView?.webContents].includes(_e.sender)) return;
  if (readOnly() && !viewingActions.has(type)) return;
  if (payload?.tabId && ownedByHestia(payload.tabId) && !viewingActions.has(type)) return;
  if (Object.hasOwn(actions, type)) actions[type](payload);
});
ipcMain.handle('suggest', (_e, text) => suggestionsFor(text));
ipcMain.handle('initial', () => viewModel());

// ---------- session: user agent, downloads, permissions ----------

function setUpSession() {
  const ses = session.defaultSession;
  // Present as plain Chrome; some sites (Google sign-in above all) refuse "Electron".
  const ua = ses.getUserAgent().replace(/\s(app-browser|Electron)\/\S+/g, '');
  // German first, as a browser set up in Germany would send it.
  ses.setUserAgent(ua, 'de-DE,de,en-US,en');
  ses.setSpellCheckerLanguages(['de-DE', 'en-US']);
  app.userAgentFallback = ua;

  ses.on('will-download', (_e, item) => {
    const dir = app.getPath('downloads');
    const name = item.getFilename();
    const ext = path.extname(name);
    let target = path.join(dir, name);
    for (let n = 1; fs.existsSync(target); n++) target = path.join(dir, `${path.basename(name, ext)} (${n})${ext}`);
    item.setSavePath(target);
    const entry = { name: path.basename(target), path: target, state: 'progressing', received: 0, total: item.getTotalBytes() };
    downloads.unshift(entry);
    if (downloads.length > 20) downloads.length = 20;
    item.on('updated', () => { entry.received = item.getReceivedBytes(); changed(); });
    item.once('done', (_ev, st) => {
      entry.state = st;
      changed();
      if (st === 'completed') win.webContents.send('toast', `Downloaded ${entry.name}`);
    });
    changed();
  });

  const silentlyAllowed = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock', 'window-management']);
  const asked = { media: 'use your camera or microphone', geolocation: 'know your location', notifications: 'show notifications', 'clipboard-read': 'read your clipboard', midi: 'use MIDI devices', midiSysex: 'use MIDI devices' };
  ses.setPermissionRequestHandler(async (wc, permission, callback, details) => {
    if (silentlyAllowed.has(permission)) return callback(true);
    if (!asked[permission] || !win) return callback(false);
    let origin = '';
    try { origin = new URL(details.requestingUrl || wc.getURL()).origin; } catch {}
    const key = origin + '|' + permission;
    if (permissionAnswers.has(key)) return callback(permissionAnswers.get(key));
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Allow', 'Block'], defaultId: 1, cancelId: 1,
      message: `${origin || 'This site'} wants to ${asked[permission]}.`,
      detail: 'The answer holds until the browser restarts.',
    });
    permissionAnswers.set(key, response === 0);
    callback(response === 0);
  });
}

// ---------- the window ----------

function windowBounds() {
  const saved = state.window && state.window.bounds;
  if (saved) {
    const area = screen.getDisplayMatching(saved).workArea;
    const visible = saved.x < area.x + area.width - 100 && saved.x + saved.width > area.x + 100 && saved.y >= area.y - 20 && saved.y < area.y + area.height - 100;
    if (visible) return saved;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1400, area.width - 80);
  const height = Math.min(900, area.height - 80);
  return { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height };
}

function createWindow() {
  win = new BrowserWindow({
    ...windowBounds(),
    minWidth: 600,
    show: !HEADLESS,
    minHeight: 400,
    // No title bar of its own; Windows draws minimise, maximise and close at the top right.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: RAIL, symbolColor: '#dfe1ee', height: TOP },
    backgroundColor: RAIL,
    title: 'Odysseus',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, backgroundThrottling: !HEADLESS },
  });
  if (state.window && state.window.maximized) win.maximize();
  win.loadFile(path.join(RENDERER, 'index.html'));
  win.webContents.on('before-input-event', (e, input) => onInput(e, input));
  win.on('resize', () => { layout(); scheduleSave(); });
  win.on('move', scheduleSave);
  win.on('maximize', changed);
  win.on('unmaximize', changed);
  win.on('leave-full-screen', () => {
    if (fullscreenTabId) {
      const view = views.get(fullscreenTabId);
      fullscreenTabId = null;
      if (view) view.webContents.executeJavaScript('document.fullscreenElement && document.exitFullscreen()').catch(() => {});
    }
    changed();
  });
  win.on('focus', () => setImmediate(focusActive));
  win.on('close', saveNow);
  win.on('closed', () => { win = null; });
  win.webContents.once('did-finish-load', () => {
    changed();
    focusActive();
  });
}

// URLs given on the command line, e.g. when set as the default browser.
function urlsFromArgs(argv) {
  return argv.slice(1).filter((a) => /^(https?|file):/i.test(a));
}

function focusWindow() {
  if (win.isMinimized()) win.restore();
  win.focus();
}

// ---------- start ----------

app.setName('app-browser');
// The interface language Chromium reports to pages (navigator.language).
app.commandLine.appendSwitch('lang', 'de-DE');
// A separate profile for trying things out: APP_BROWSER_DATA=<folder>
if (process.env.APP_BROWSER_DATA) app.setPath('userData', path.resolve(process.env.APP_BROWSER_DATA));
const APP_ID = 'fburgerdev.app-browser';
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

// The taskbar joins a window to a pinned icon by the app id. Shortcuts made without one
// (the installer's, or a pin made by the user) do not match the running window, which
// then gets an icon of its own next to the pinned one. Writing the id into them, on every
// start, makes the window open over its pin.
function tieShortcutsToApp() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const roaming = app.getPath('appData');
  const paths = [
    path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Odysseus.lnk'),
    path.join(roaming, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar', 'Odysseus.lnk'),
  ];
  for (const lnk of paths) {
    try {
      if (!fs.existsSync(lnk)) continue;
      if (shell.readShortcutLink(lnk).appUserModelId === APP_ID) continue;
      shell.writeShortcutLink(lnk, 'update', { appUserModelId: APP_ID });
    } catch (err) {
      console.error('shortcut', lnk, err.message);
    }
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const pendingUrls = [];
  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (!/^(https?|file):/i.test(url)) return;
    if (win) openTab(url);
    else pendingUrls.push(url);
  });
  app.on('second-instance', (_e, argv) => {
    if (!win) { pendingUrls.push(...urlsFromArgs(argv)); return; }
    focusWindow();
    for (const url of urlsFromArgs(argv)) openTab(url);
  });

  app.whenReady().then(() => {
    tieShortcutsToApp();
    moveOldFiles();
    // No data of its own yet (a new device): what Atlas has wins over the defaults.
    const fresh = !fs.existsSync(dataFile('state.json'));
    state = S.loadState(readJson('state.json'));
    history = H.loadHistory(readJson('history.json'));
    store = new PasswordStore({ file: dataFile('logins.age'), keyFile: state.settings.ageKey || undefined });
    logins = createLogins({
      store, ipcMain, clipboard, dialog,
      getWin: () => win,
      getState: () => state,
      changed,
      openOverlay, closeOverlay,
      isOverlay: (wc) => !!overlay && wc === overlay.webContents,
      toast: (text) => win && win.webContents.send('toast', text),
    });
    Object.assign(actions, logins.actions);
    store.load().then(changed);
    // The first start after the move to Atlas has no sync.json yet: what is here is the starting
    // state and goes to Atlas as it is.
    sync = new AtlasSync({ dir: dataDir(), url: atlasUrl, items: sharedItems, files: deviceFiles, apply: applyTaken, fresh, log: (m) => console.error('sync:', m) });
    sync.notice();
    sync.sync().then(changed);
    setInterval(() => { saveNow(); sync.sync().then(changed); }, SYNC_MS);
    S.archiveStale(state);
    setUpSession();
    Menu.setApplicationMenu(null);
    createWindow();
    hestiaControl = startHestiaControl({
      openHome: (url) => {
        openTab(url, { spaceId: 'home' });
        focusWindow();
      },
      listTabIds: () => S.orderedTabs(S.getSpace(state, 'hestia')),
      contentsFor: (id) => ownedByHestia(id) ? ensureView(id).webContents : null,
      ...(process.env.APP_BROWSER_DATA && { directory: path.join(dataDir(), 'control') }),
    });
    ensurePeek(); // loaded ahead, so the first slide-in is as quick as the rest
    for (const url of [...urlsFromArgs(process.argv), ...pendingUrls.splice(0)]) openTab(url);
    if (process.env.APP_BROWSER_SITECHECK) {
      require('../../scripts/sitecheck.js')({
        app,
        run: (what, arg) => (what === 'open' ? openTab(arg) : views.get(arg).webContents),
      });
    }
    if (process.env.APP_BROWSER_SMOKE) {
      require('../../scripts/smoke.js')({
        app,
        paths: { preload: PRELOAD, renderer: RENDERER },
        getWindow: () => win,
        run: (what, arg) => {
          const space = S.activeSpace(state);
          if (what === 'open') return openTab(arg);
          if (what === 'pinFirst') { S.pinTab(state, space.tabs[space.tabs.length - 1]); return changed(); }
          if (what === 'splitTwo') { const ids = S.orderedTabs(space); S.setSplit(state, ids[1], ids[0]); return afterSwitch(); }
          if (what === 'command') return runCommand(arg);
          if (what === 'closeOverlay') return closeOverlay();
          if (what === 'peek') return setPeek(arg);
          if (what === 'peekContents') return peekView.webContents;
          if (what === 'switchFirst') return switchSpace(S.spaceForNumber(state, 1).id);
          if (what === 'activeSpace') return S.activeSpace(state).name;
          if (what === 'peekState') return { peeking, hidden: sidebarHidden(), onTop: !!peekView && win.contentView.children.includes(peekView), bounds: peekView ? peekView.getBounds() : null };
          if (what === 'state') return S.serialize(state);
          if (what === 'logins') return store.status();
          if (what === 'contents') return views.get(arg).webContents;
          if (what === 'overlayMode') return overlayMode;
          if (what === 'answer') return actions.pwAnswer({ choice: arg });
        },
      });
    }
    setInterval(() => {
      const gone = S.archiveStale(state);
      if (gone.length) {
        gone.forEach(destroyView);
        changed();
      }
    }, ARCHIVE_CHECK_MS);
  });

  let pushedOnQuit = false;
  app.on('before-quit', (e) => {
    hestiaControl?.close();
    hestiaControl = null;
    saveNow();
    if (pushedOnQuit || !sync) return;
    e.preventDefault();
    pushedOnQuit = true;
    const done = () => app.quit();
    Promise.race([sync.sync(), new Promise((r) => setTimeout(r, 15000))]).then(done, done);
  });
  app.on('window-all-closed', () => app.quit());
}
