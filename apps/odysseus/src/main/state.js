'use strict';
const {visible}=require('./privacy');
// The browser's model: spaces, their pinned and normal tabs, the archive and
// the settings. Pure data, no Electron, so it can be tested with node --test.
// Every function changes the state in place.

const ARCHIVE_LIMIT = 500;
// Dot's colours: blue, amber, green, violet, sea, rose.
const COLORS = ['#7aa8ff', '#f5b75c', '#8fd0a8', '#c3a6ff', '#2fbfb0', '#ff8f8f'];
const COLOR_NAMES = ['Blue', 'Amber', 'Green', 'Violet', 'Sea', 'Rose'];
// The first version's colours, carried over to their new counterparts.
const OLD_COLORS = { '#6b7bd6': '#7aa8ff', '#d9785a': '#ff8f8f', '#3f9e8f': '#2fbfb0', '#9fcfca': '#2fbfb0', '#9a62b3': '#c3a6ff', '#c9a227': '#f5b75c', '#6f8796': '#8fd0a8' };
const DEFAULT_SETTINGS = {
  searchEngine: 'https://www.google.com/search?q=%s',
  archiveAfterHours: 12,
  sidebarWidth: 260,
  sidebarHidden: false, // true: the sidebar shows only when the pointer rests at the left edge
  neverSavePasswords: [], // sites where the "Save password?" bar does not come
  atlasUrl: 'http://127.0.0.1:4700', // where Atlas is, which syncs the data (this device's own setting)
};

let counter = 0;
function newId(prefix) {
  counter += 1;
  return prefix + Date.now().toString(36) + counter.toString(36) + Math.random().toString(36).slice(2, 6);
}

function makeSpace(id, name, color) {
  return { id, name, color, pinned: [], tabs: [], activeTabId: null, previousTabId: null, split: null };
}

function createState() {
  const space = makeSpace('home', 'Home', COLORS[0]);
  const hestia = makeSpace('hestia', 'Hestia', COLORS[3]);
  return { version: 2, spaces: [space, hestia], activeSpaceId: space.id, tabs: {}, archive: [], settings: { ...DEFAULT_SETTINGS }, window: null };
}

// ---- lookups ----

function getSpace(state, id) {
  return state.spaces.find((s) => s.id === id) || null;
}

function activeSpace(state) {
  return getSpace(state, state.activeSpaceId) || state.spaces[0];
}

function spaceOfTab(state, tabId) {
  return state.spaces.find((s) => s.pinned.includes(tabId) || s.tabs.includes(tabId)) || null;
}

function isPinned(state, tabId) {
  return !!(state.tabs[tabId] && state.tabs[tabId].pinnedUrl);
}

// Tabs of a space in sidebar order: pinned first, then the others.
function orderedTabs(space) {
  return [...space.pinned, ...space.tabs];
}

// ---- spaces ----

function setSpaceColor(state, id, color) {
  const space = getSpace(state, id);
  if (space && /^#[0-9a-f]{6}$/i.test(color)) space.color = color;
}

// Every change of space goes through here, so "back to the last space" knows where.
function setActiveSpace(state, id) {
  if (!getSpace(state, id) || state.activeSpaceId === id) return;
  state.previousSpaceId = state.activeSpaceId;
  state.activeSpaceId = id;
}

function switchSpace(state, id) {
  setActiveSpace(state, id);
}

// Ctrl+Space: the space you were in before this one.
function toggleLastSpace(state) {
  setActiveSpace(state, state.activeSpaceId === 'home' ? 'hestia' : 'home');
}

function spaceNumbers() {
  return new Map([['home', 1], ['hestia', 2]]);
}

function spaceForNumber(state, number) {
  if (number === 9) return getSpace(state, 'home'); // legacy Home shortcut
  for (const [id, n] of spaceNumbers(state)) if (n === number) return getSpace(state, id);
  return null;
}

// Move only the ownership record. Live views stay keyed by the original tab id.
function handoffTab(state, tabId) {
  const from = spaceOfTab(state, tabId);
  if (!from) return;
  const spaceId = from.id === 'home' ? 'hestia' : 'home';
  moveTab(state, tabId, { spaceId, list: isPinned(state, tabId) ? 'pinned' : 'tabs', index: 0 });
  activateTab(state, tabId);
}

// ---- tabs ----

// Opens a tab at the top of the space's normal tabs (or right below `afterTabId`).
function openTab(state, url, opts = {}) {
  const now = opts.now ?? Date.now();
  const space = getSpace(state, opts.spaceId) || getSpace(state, 'home');
  const tab = { id: newId('t'), url, title: opts.title || '', favicon: opts.favicon || null, lastActive: now };
  state.tabs[tab.id] = tab;
  let index = 0;
  if (opts.afterTabId) {
    const i = space.tabs.indexOf(opts.afterTabId);
    if (i >= 0) index = i + 1;
  }
  space.tabs.splice(index, 0, tab.id);
  if (!opts.background) activateTab(state, tab.id, now);
  return tab;
}

function activateTab(state, tabId, now = Date.now()) {
  const space = spaceOfTab(state, tabId);
  if (!space) return;
  if (space.activeTabId !== tabId) {
    space.previousTabId = space.activeTabId;
    space.activeTabId = tabId;
  }
  state.tabs[tabId].lastActive = now;
  setActiveSpace(state, space.id);
}

function updateTab(state, tabId, patch) {
  const tab = state.tabs[tabId];
  if (!tab) return;
  for (const key of ['url', 'title', 'favicon']) if (patch[key] !== undefined) tab[key] = patch[key];
}

// The tab to show when `tabId` goes away: the one below it, else the one
// above, else nothing.
function pickNext(space, tabId) {
  const list = orderedTabs(space);
  const i = list.indexOf(tabId);
  const rest = list.filter((id) => id !== tabId);
  if (!rest.length) return null;
  if (space.previousTabId && rest.includes(space.previousTabId) && !space.pinned.includes(tabId)) {
    // Arc-like: going back to where you came from feels natural for a quick lookup.
    return space.previousTabId;
  }
  return rest[Math.min(i, rest.length - 1)] ?? rest[0];
}

function toArchive(state, tabId, spaceId, now) {
  const tab = state.tabs[tabId];
  if (!tab || !tab.url || tab.url.startsWith('data:')) return;
  state.archive.unshift({ ...(tab.legacySpace && { legacySpace: tab.legacySpace }), url: tab.url, title: tab.title, favicon: tab.favicon, spaceId, closedAt: now });
  if (state.archive.length > ARCHIVE_LIMIT) state.archive.length = ARCHIVE_LIMIT;
}

function leaveTab(space, tabId) {
  let nextTabId = space.activeTabId;
  if (space.activeTabId === tabId) {
    nextTabId = pickNext(space, tabId);
    space.activeTabId = nextTabId;
    space.previousTabId = null;
  }
  if (space.previousTabId === tabId) space.previousTabId = null;
  if (space.split && (space.split.left === tabId || space.split.right === tabId)) space.split = null;
  return nextTabId;
}

// Closes a tab. A normal tab goes to the archive. A pinned tab stays in the
// sidebar, goes back to its pinned address and is unloaded.
function closeTab(state, tabId, now = Date.now()) {
  const space = spaceOfTab(state, tabId);
  if (!space) return { kind: 'none', nextTabId: null };
  const nextTabId = leaveTab(space, tabId);
  if (isPinned(state, tabId)) {
    const tab = state.tabs[tabId];
    tab.url = tab.pinnedUrl;
    if (tab.pinnedTitle) tab.title = tab.pinnedTitle;
    return { kind: 'unloaded', nextTabId };
  }
  toArchive(state, tabId, space.id, now);
  space.tabs = space.tabs.filter((id) => id !== tabId);
  delete state.tabs[tabId];
  return { kind: 'closed', nextTabId };
}

function pinTab(state, tabId) {
  const space = spaceOfTab(state, tabId);
  const tab = state.tabs[tabId];
  if (!space || !tab || tab.pinnedUrl) return;
  space.tabs = space.tabs.filter((id) => id !== tabId);
  space.pinned.push(tabId);
  tab.pinnedUrl = tab.url;
  tab.pinnedTitle = tab.title;
}

function unpinTab(state, tabId) {
  const space = spaceOfTab(state, tabId);
  const tab = state.tabs[tabId];
  if (!space || !tab || !tab.pinnedUrl) return;
  space.pinned = space.pinned.filter((id) => id !== tabId);
  space.tabs.unshift(tabId);
  delete tab.pinnedUrl;
  delete tab.pinnedTitle;
}

// Moves a tab to a list ('pinned' or 'tabs') of a space at an index; moving
// between the lists pins or unpins it, moving between spaces carries it over.
function moveTab(state, tabId, { spaceId, list, index }) {
  const from = spaceOfTab(state, tabId);
  const to = getSpace(state, spaceId) || from;
  const tab = state.tabs[tabId];
  if (!from || !to || !tab) return;
  if (from !== to) leaveTab(from, tabId);
  const wasPinned = from.pinned.includes(tabId);
  const fromList = wasPinned ? from.pinned : from.tabs;
  const oldIndex = fromList.indexOf(tabId);
  fromList.splice(oldIndex, 1);
  const target = list === 'pinned' ? to.pinned : to.tabs;
  let at = index ?? target.length;
  if (from === to && (list === 'pinned') === wasPinned && oldIndex < at) at -= 1;
  target.splice(Math.max(0, Math.min(at, target.length)), 0, tabId);
  if (list === 'pinned' && !tab.pinnedUrl) {
    tab.pinnedUrl = tab.url;
    tab.pinnedTitle = tab.title;
  } else if (list !== 'pinned' && tab.pinnedUrl) {
    delete tab.pinnedUrl;
    delete tab.pinnedTitle;
  }
}

// Points a pinned tab's saved address at where it is now.
function repinHere(state, tabId) {
  const tab = state.tabs[tabId];
  if (!tab || !tab.pinnedUrl) return;
  tab.pinnedUrl = tab.url;
  tab.pinnedTitle = tab.title;
}

// Normal tabs not looked at for `archiveAfterHours` go to the archive.
// The active tab and the tabs of the shown split stay. Returns their ids.
function archiveStale(state, now = Date.now()) {
  const hours = Number(state.settings.archiveAfterHours);
  if (!(hours > 0)) return [];
  const cutoff = now - hours * 3600e3;
  const archived = [];
  for (const space of state.spaces) {
    const keep = new Set([space.activeTabId]);
    if (space.split) {
      keep.add(space.split.left);
      keep.add(space.split.right);
    }
    for (const tabId of [...space.tabs]) {
      if (keep.has(tabId)) continue;
      if (space.id !== 'hestia' && Math.max(state.tabs[tabId].lastActive || 0, state.tabs[tabId].migratedAt || 0) < cutoff) {
        closeTab(state, tabId, now);
        archived.push(tabId);
      }
    }
  }
  return archived;
}

function restoreArchived(state, index, now = Date.now()) {
  const entry = state.archive[index];
  if (!entry) return null;
  state.archive.splice(index, 1);
  const tab = openTab(state, entry.url, { title: entry.title, favicon: entry.favicon, now });
  if (entry.legacySpace) tab.legacySpace = entry.legacySpace;
  return tab;
}

function reopenLastClosed(state, now = Date.now()) {
  return restoreArchived(state, 0, now);
}

// ---- split view ----

function setSplit(state, left, right) {
  const space = spaceOfTab(state, left);
  if (!space || left === right || spaceOfTab(state, right) !== space) return;
  space.split = { left, right };
  activateTab(state, left);
}

function clearSplit(state, spaceId) {
  const space = getSpace(state, spaceId) || activeSpace(state);
  space.split = null;
}

// The tab ids to show in the content area: two when the active tab is part
// of the space's split, else one, else none.
function visibleTabs(state) {
  const space = activeSpace(state);
  const active = space.activeTabId;
  if (!active || !state.tabs[active]) return [];
  if (space.split && (space.split.left === active || space.split.right === active)) {
    return [space.split.left, space.split.right];
  }
  return [active];
}

// ---- saving ----

function serialize(state) {
  const copy=JSON.parse(JSON.stringify(state));
  for (const [id,tab] of Object.entries(copy.tabs)) if (!visible(tab)) {
    const space=spaceOfTab(copy,id);
    if(space){
      leaveTab(space,id);
      space.tabs=space.tabs.filter(key=>key!==id);
      space.pinned=space.pinned.filter(key=>key!==id);
    }
    delete copy.tabs[id];
  }
  copy.archive=copy.archive.filter(visible);
  return copy;
}

// Reads a saved state, repairing anything missing or broken.
function loadState(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.spaces) || !raw.spaces.length) return createState();
  const state = {
    version: 2,
    spaces: [],
    activeSpaceId: raw.activeSpaceId,
    previousSpaceId: raw.previousSpaceId || null,
    tabs: {},
    archive: Array.isArray(raw.archive) ? raw.archive.filter((a) => visible(a) && typeof a.url === 'string').slice(0, ARCHIVE_LIMIT) : [],
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) },
    window: raw.window || null,
  };
  const rawTabs = raw.tabs && typeof raw.tabs === 'object' ? raw.tabs : {};
  const seen = new Set();
  const keepTab = (id) => {
    const t = rawTabs[id];
    if (!visible(t) || typeof t.url !== 'string' || seen.has(id)) return false;
    seen.add(id);
    state.tabs[id] = { ...t, id };
    return true;
  };
  for (const s of raw.spaces) {
    if (!s || !s.id) continue;
    const space = {
      id: s.id,
      name: s.name || 'Space',
      color: OLD_COLORS[s.color] || (COLORS.includes(s.color) ? s.color : COLORS[0]),
      pinned: (s.pinned || []).filter(keepTab),
      tabs: (s.tabs || []).filter(keepTab),
      activeTabId: null,
      previousTabId: null,
      split: null,
    };
    for (const id of space.pinned) if (!state.tabs[id].pinnedUrl) state.tabs[id].pinnedUrl = state.tabs[id].url;
    for (const id of space.tabs) delete state.tabs[id].pinnedUrl;
    const all = orderedTabs(space);
    space.activeTabId = all.includes(s.activeTabId) ? s.activeTabId : all[0] || null;
    if (all.includes(s.previousTabId) && s.previousTabId !== space.activeTabId) space.previousTabId = s.previousTabId;
    if (s.split && all.includes(s.split.left) && all.includes(s.split.right) && s.split.left !== s.split.right) {
      space.split = { left: s.split.left, right: s.split.right };
    }
    state.spaces.push(space);
  }
  const sources = state.spaces;
  state.spaces = createState().spaces;
  const ownerId = (id) => id === 'hestia' ? 'hestia' : 'home';
  for (const source of sources) {
    const target = getSpace(state, ownerId(source.id));
    if (source.id === target.id || source.name.toLowerCase() === 'home') target.color = source.color;
    target.pinned.push(...source.pinned);
    target.tabs.push(...source.tabs);
    if (source.id !== target.id) {
      for (const id of orderedTabs(source)) {
        const tab = state.tabs[id];
        tab.legacySpace = { id: source.id, name: source.name };
        tab.migratedAt ??= Date.now();
      }
    }
    if (source.activeTabId && (!target.activeTabId || source.id === raw.activeSpaceId)) {
      target.activeTabId = source.activeTabId;
      target.previousTabId = source.previousTabId;
      target.split = source.split;
    }
  }
  state.archive = state.archive.map(entry => {
    const source = sources.find(s => s.id === entry.spaceId);
    if (!source || source.id === ownerId(source.id)) return entry;
    return { ...entry, spaceId: 'home', legacySpace: { id: source.id, name: source.name } };
  });
  state.activeSpaceId = ownerId(raw.activeSpaceId);
  state.previousSpaceId = raw.previousSpaceId ? ownerId(raw.previousSpaceId) : null;
  return state;
}

// ---- syncing through Atlas ----
// The state splits into what every device shares and what stays on this one. Shared items, one
// per key, merged by "the newer one wins" (datasync.js): `space/<id>` (name, colour, place in the
// order, pinned tabs at their pinned address) and `settings/main`. Device-local, never merged: the
// session (open tabs, which tab and space is active, the split, the archive, the window, the
// settings that belong to a machine) and, beside it, the history.

const DEVICE_SETTINGS = ['ageKey', 'atlasUrl', 'sidebarWidth', 'sidebarHidden'];

function splitState(state) {
  state=serialize(state);
  const items = {};
  state.spaces.forEach((s, order) => {
    items[`space/${s.id}`] = {
      name: s.name,
      color: s.color,
      order,
      pinned: s.pinned.filter((id) => state.tabs[id]).map((id) => {
        const t = state.tabs[id];
        return { ...(t.legacySpace && { legacySpace: t.legacySpace }), id, url: t.pinnedUrl || t.url, title: t.pinnedTitle ?? t.title ?? '' };
      }),
    };
  });
  const shared = {};
  const own = {};
  for (const [k, v] of Object.entries(state.settings)) (DEVICE_SETTINGS.includes(k) ? own : shared)[k] = v;
  items['settings/main'] = shared;
  const tabs = {};
  for (const s of state.spaces) {
    for (const id of s.tabs) if (state.tabs[id]) tabs[id] = { ...state.tabs[id] };
    for (const id of s.pinned) {
      const t = state.tabs[id];
      if (t) tabs[id] = { url: t.url, title: t.title, favicon: t.favicon ?? null, lastActive: t.lastActive || 0 };
    }
  }
  const session = {
    activeSpaceId: state.activeSpaceId,
    previousSpaceId: state.previousSpaceId || null,
    spaces: Object.fromEntries(state.spaces.map((s) => [s.id, { tabs: [...s.tabs], activeTabId: s.activeTabId, previousTabId: s.previousTabId, split: s.split }])),
    tabs,
    archive: state.archive,
    window: state.window || null,
    settings: own,
  };
  return { items, session: JSON.parse(JSON.stringify(session)) };
}

// The state again from shared items and this device's session. A space that is gone (deleted on
// another device) takes its open tabs here to the archive.
function joinState(items, session = {}) {
  const local = session && typeof session === 'object' ? session : {};
  const liveTabs = local.tabs || {};
  const localSpaces = local.spaces || {};
  const spaces = Object.entries(items)
    .filter(([key, v]) => key.startsWith('space/') && v && typeof v === 'object')
    .map(([key, v]) => ({ id: key.slice('space/'.length), ...v }))
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const tabs = {};
  const raw = [];
  // A pin already migrated to a fixed owner wins over its old area's copy.
  spaces.sort((a, b) => Number(!['home', 'hestia'].includes(a.id)) - Number(!['home', 'hestia'].includes(b.id)));
  const pinnedIds = new Set(spaces.flatMap(s => Array.isArray(s.pinned) ? s.pinned.map(p => p?.id) : []));
  for (const s of spaces) {
    const pinned = [];
    for (const p of Array.isArray(s.pinned) ? s.pinned : []) {
      if (!p || !p.id || tabs[p.id] || typeof p.url !== 'string') continue;
      const live = liveTabs[p.id] || {};
      tabs[p.id] = {
        id: p.id,
        url: typeof live.url === 'string' ? live.url : p.url,
        title: live.title || p.title || '',
        favicon: live.favicon ?? null,
        lastActive: live.lastActive || 0,
        ...(p.legacySpace && { legacySpace: p.legacySpace }),
        pinnedUrl: p.url,
        pinnedTitle: p.title || '',
      };
      pinned.push(p.id);
    }
    const mine = localSpaces[s.id] || {};
    const normal = (mine.tabs || []).filter((id) => liveTabs[id] && !pinnedIds.has(id) && !tabs[id]);
    for (const id of normal) {
      tabs[id] = { ...liveTabs[id], id };
      delete tabs[id].pinnedUrl;
      delete tabs[id].pinnedTitle;
    }
    raw.push({ id: s.id, name: s.name, color: s.color, pinned, tabs: normal, activeTabId: mine.activeTabId, previousTabId: mine.previousTabId, split: mine.split });
  }
  const archive = Array.isArray(local.archive) ? [...local.archive] : [];
  const kept = new Set(spaces.map((s) => s.id));
  for (const [spaceId, mine] of Object.entries(localSpaces)) {
    if (kept.has(spaceId)) continue;
    const ids = (mine.tabs || []).filter((id) => liveTabs[id] && !tabs[id]);
    for (const id of ids) tabs[id] = { ...liveTabs[id], id };
    raw.push({ id: spaceId, name: spaceId, ...mine, tabs: ids, pinned: [] });
  }
  const shared = items['settings/main'] && typeof items['settings/main'] === 'object' ? items['settings/main'] : {};
  return loadState({
    spaces: raw.length ? raw : createState().spaces,
    activeSpaceId: local.activeSpaceId,
    previousSpaceId: local.previousSpaceId,
    tabs,
    archive,
    settings: { ...shared, ...(local.settings || {}) },
    window: local.window || null,
  });
}

module.exports = {
  ARCHIVE_LIMIT,
  COLORS,
  COLOR_NAMES,
  DEFAULT_SETTINGS,
  createState,
  getSpace,
  activeSpace,
  spaceOfTab,
  isPinned,
  orderedTabs,
  setSpaceColor,
  switchSpace,
  toggleLastSpace,
  spaceNumbers,
  spaceForNumber,
  handoffTab,
  openTab,
  activateTab,
  updateTab,
  closeTab,
  pinTab,
  unpinTab,
  moveTab,
  repinHere,
  archiveStale,
  restoreArchived,
  reopenLastClosed,
  setSplit,
  clearSplit,
  visibleTabs,
  serialize,
  loadState,
  DEVICE_SETTINGS,
  splitState,
  joinState,
};
