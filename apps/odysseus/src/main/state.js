'use strict';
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

function makeSpace(name, color) {
  return { id: newId('s'), name, color, pinned: [], tabs: [], activeTabId: null, previousTabId: null, split: null };
}

function createState() {
  const space = makeSpace('Home', COLORS[0]);
  return { version: 1, spaces: [space], activeSpaceId: space.id, tabs: {}, archive: [], settings: { ...DEFAULT_SETTINGS }, window: null };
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

function addSpace(state, name) {
  const color = COLORS[state.spaces.length % COLORS.length];
  const space = makeSpace(name || `Space ${state.spaces.length + 1}`, color);
  state.spaces.push(space);
  setActiveSpace(state, space.id);
  return space;
}

function renameSpace(state, id, name) {
  const space = getSpace(state, id);
  if (space && name && name.trim()) space.name = name.trim();
}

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
  if (getSpace(state, state.previousSpaceId)) setActiveSpace(state, state.previousSpaceId);
}

const isHome = (space) => /^home$/i.test(space.name.trim());

// The number keys: the areas 1 to 8 in their order, Home always 9, so the
// numbers stay put however many areas there are.
function spaceNumbers(state) {
  const numbers = new Map();
  let n = 0;
  for (const s of state.spaces) if (!isHome(s) && n < 8) numbers.set(s.id, ++n);
  const home = state.spaces.find(isHome);
  if (home) numbers.set(home.id, 9);
  return numbers;
}

function spaceForNumber(state, number) {
  for (const [id, n] of spaceNumbers(state)) if (n === number) return getSpace(state, id);
  return null;
}

// Spaces are the brain's areas (Florian, 06-12-2026). `areas` is [{ name }] in the brain's order.
// An area gets the space of that name (any case), else a new one with the fixed id `area-<slug>`,
// so two devices that both create it end up with one. Spaces that are no area are removed, their tabs
// to the archive (Florian, 07-12-2026: "only the area spaces remain"); `removed` collects those tab
// ids. Home stays, last. Returns whether anything changed.
const areaId = (name) => 'area-' + String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function alignAreas(state, areas, removed = [], now = Date.now()) {
  const list = (Array.isArray(areas) ? areas : []).filter((a) => a && typeof a.name === 'string' && a.name.trim());
  if (!list.length) return false;
  const before = state.spaces.map((s) => s.id).join();
  const used = new Set();
  const areaSpaces = [];
  for (const a of list) {
    const name = a.name.trim();
    const id = areaId(name);
    let space = state.spaces.find((s) => s.id === id) || state.spaces.find((s) => !used.has(s.id) && !isHome(s) && s.name.trim().toLowerCase() === name.toLowerCase());
    if (!space) {
      space = makeSpace(name, COLORS[(areaSpaces.length + 0) % COLORS.length]);
      space.id = id;
      state.spaces.push(space);
    }
    space.name = name; // the brain's spelling
    used.add(space.id);
    areaSpaces.push(space);
  }
  for (const s of state.spaces.filter((x) => !used.has(x.id) && !isHome(x))) removed.push(...removeSpace(state, s.id, now));
  const home = state.spaces.filter((s) => !used.has(s.id) && isHome(s));
  state.spaces = [...areaSpaces, ...home];
  if (!getSpace(state, state.activeSpaceId)) state.activeSpaceId = state.spaces[0].id;
  return state.spaces.map((s) => s.id).join() !== before;
}

// Removes a space; its tabs go to the archive. The last space stays.
// Returns the ids of the tabs that were removed.
function removeSpace(state, id, now = Date.now()) {
  if (state.spaces.length <= 1) return [];
  const space = getSpace(state, id);
  if (!space) return [];
  const removed = orderedTabs(space);
  for (const tabId of removed) {
    toArchive(state, tabId, space.id, now);
    delete state.tabs[tabId];
  }
  state.spaces = state.spaces.filter((s) => s.id !== id);
  if (state.activeSpaceId === id) state.activeSpaceId = state.spaces[0].id;
  return removed;
}

function moveSpace(state, id, index) {
  const from = state.spaces.findIndex((s) => s.id === id);
  if (from < 0) return;
  const [space] = state.spaces.splice(from, 1);
  state.spaces.splice(Math.max(0, Math.min(index, state.spaces.length)), 0, space);
}

// ---- tabs ----

// Opens a tab at the top of the space's normal tabs (or right below `afterTabId`).
function openTab(state, url, opts = {}) {
  const now = opts.now ?? Date.now();
  const space = getSpace(state, opts.spaceId) || activeSpace(state);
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
  state.archive.unshift({ url: tab.url, title: tab.title, favicon: tab.favicon, spaceId, closedAt: now });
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
      if ((state.tabs[tabId].lastActive || 0) < cutoff) {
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
  const spaceId = getSpace(state, entry.spaceId) ? entry.spaceId : state.activeSpaceId;
  return openTab(state, entry.url, { spaceId, title: entry.title, favicon: entry.favicon, now });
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
  return JSON.parse(JSON.stringify(state));
}

// Reads a saved state, repairing anything missing or broken.
function loadState(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.spaces) || !raw.spaces.length) return createState();
  const state = {
    version: 1,
    spaces: [],
    activeSpaceId: raw.activeSpaceId,
    previousSpaceId: raw.previousSpaceId || null,
    tabs: {},
    archive: Array.isArray(raw.archive) ? raw.archive.filter((a) => a && typeof a.url === 'string').slice(0, ARCHIVE_LIMIT) : [],
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) },
    window: raw.window || null,
  };
  const rawTabs = raw.tabs && typeof raw.tabs === 'object' ? raw.tabs : {};
  const seen = new Set();
  const keepTab = (id) => {
    const t = rawTabs[id];
    if (!t || typeof t.url !== 'string' || seen.has(id)) return false;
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
  if (!state.spaces.length) return createState();
  if (!getSpace(state, state.activeSpaceId)) state.activeSpaceId = state.spaces[0].id;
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
  const items = {};
  state.spaces.forEach((s, order) => {
    items[`space/${s.id}`] = {
      name: s.name,
      color: s.color,
      order,
      pinned: s.pinned.filter((id) => state.tabs[id]).map((id) => {
        const t = state.tabs[id];
        return { id, url: t.pinnedUrl || t.url, title: t.pinnedTitle ?? t.title ?? '' };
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
function joinState(items, session = {}, now = Date.now()) {
  const local = session && typeof session === 'object' ? session : {};
  const liveTabs = local.tabs || {};
  const localSpaces = local.spaces || {};
  const spaces = Object.entries(items)
    .filter(([key, v]) => key.startsWith('space/') && v && typeof v === 'object')
    .map(([key, v]) => ({ id: key.slice('space/'.length), ...v }))
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const tabs = {};
  const raw = [];
  for (const s of spaces) {
    const pinned = [];
    for (const p of Array.isArray(s.pinned) ? s.pinned : []) {
      if (!p || !p.id || typeof p.url !== 'string') continue;
      const live = liveTabs[p.id] || {};
      tabs[p.id] = {
        id: p.id,
        url: typeof live.url === 'string' ? live.url : p.url,
        title: live.title || p.title || '',
        favicon: live.favicon ?? null,
        lastActive: live.lastActive || 0,
        pinnedUrl: p.url,
        pinnedTitle: p.title || '',
      };
      pinned.push(p.id);
    }
    const mine = localSpaces[s.id] || {};
    const normal = (mine.tabs || []).filter((id) => liveTabs[id] && !tabs[id]);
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
    for (const id of mine.tabs || []) {
      const t = liveTabs[id];
      if (t && typeof t.url === 'string' && !t.url.startsWith('data:') && !tabs[id]) archive.unshift({ url: t.url, title: t.title, favicon: t.favicon, spaceId, closedAt: now });
    }
  }
  const shared = items['settings/main'] && typeof items['settings/main'] === 'object' ? items['settings/main'] : {};
  return loadState({
    spaces: raw,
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
  addSpace,
  renameSpace,
  setSpaceColor,
  switchSpace,
  toggleLastSpace,
  spaceNumbers,
  spaceForNumber,
  removeSpace,
  moveSpace,
  alignAreas,
  areaId,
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
