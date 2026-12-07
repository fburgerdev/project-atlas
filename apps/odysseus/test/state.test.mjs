import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const S = require('../src/main/state.js');

const HOUR = 3600e3;

function withTabs(n) {
  const state = S.createState();
  const tabs = [];
  for (let i = 0; i < n; i++) tabs.push(S.openTab(state, `https://site${i}.org/`, { now: 1000 + i }));
  return { state, tabs, space: S.activeSpace(state) };
}

test('a new tab goes to the top and becomes active', () => {
  const { state, tabs, space } = withTabs(2);
  assert.deepEqual(space.tabs, [tabs[1].id, tabs[0].id]);
  assert.equal(space.activeTabId, tabs[1].id);
});

test('a link opened from a tab lands right below it, in the background', () => {
  const { state, tabs, space } = withTabs(2);
  const child = S.openTab(state, 'https://x.org/', { afterTabId: tabs[1].id, background: true });
  assert.deepEqual(space.tabs, [tabs[1].id, child.id, tabs[0].id]);
  assert.equal(space.activeTabId, tabs[1].id);
});

test('closing a tab archives it and returns to the tab you came from', () => {
  const { state, tabs, space } = withTabs(3);
  S.activateTab(state, tabs[0].id);
  S.activateTab(state, tabs[2].id);
  const r = S.closeTab(state, tabs[2].id, 5000);
  assert.equal(r.kind, 'closed');
  assert.equal(space.activeTabId, tabs[0].id);
  assert.equal(state.tabs[tabs[2].id], undefined);
  assert.equal(state.archive[0].url, 'https://site2.org/');
  assert.equal(state.archive[0].closedAt, 5000);
});

test('closing the last tab leaves nothing active', () => {
  const { state, tabs, space } = withTabs(1);
  S.closeTab(state, tabs[0].id);
  assert.equal(space.activeTabId, null);
  assert.deepEqual(S.visibleTabs(state), []);
});

test('a pinned tab survives closing and goes back to its pinned page', () => {
  const { state, tabs, space } = withTabs(2);
  S.pinTab(state, tabs[0].id);
  assert.deepEqual(space.pinned, [tabs[0].id]);
  S.updateTab(state, tabs[0].id, { url: 'https://site0.org/deep/page' });
  const r = S.closeTab(state, tabs[0].id);
  assert.equal(r.kind, 'unloaded');
  assert.deepEqual(space.pinned, [tabs[0].id]);
  assert.equal(state.tabs[tabs[0].id].url, 'https://site0.org/');
  assert.equal(state.archive.length, 0);
});

test('repinning keeps the current page as the pinned one', () => {
  const { state, tabs } = withTabs(1);
  S.pinTab(state, tabs[0].id);
  S.updateTab(state, tabs[0].id, { url: 'https://site0.org/inbox' });
  S.repinHere(state, tabs[0].id);
  S.closeTab(state, tabs[0].id);
  assert.equal(state.tabs[tabs[0].id].url, 'https://site0.org/inbox');
});

test('unpinning puts the tab on top of the normal tabs', () => {
  const { state, tabs, space } = withTabs(2);
  S.pinTab(state, tabs[0].id);
  S.unpinTab(state, tabs[0].id);
  assert.deepEqual(space.pinned, []);
  assert.equal(space.tabs[0], tabs[0].id);
  assert.equal(state.tabs[tabs[0].id].pinnedUrl, undefined);
});

test('moving a tab reorders, pins by dropping into pinned, and crosses spaces', () => {
  const { state, tabs, space } = withTabs(3); // order: t2 t1 t0
  S.moveTab(state, tabs[2].id, { spaceId: space.id, list: 'tabs', index: 3 });
  assert.deepEqual(space.tabs, [tabs[1].id, tabs[0].id, tabs[2].id]);
  S.moveTab(state, tabs[0].id, { spaceId: space.id, list: 'pinned', index: 0 });
  assert.deepEqual(space.pinned, [tabs[0].id]);
  assert.ok(state.tabs[tabs[0].id].pinnedUrl);
  const other = S.addSpace(state, 'Work');
  S.switchSpace(state, space.id);
  S.moveTab(state, tabs[1].id, { spaceId: other.id, list: 'tabs', index: 0 });
  assert.deepEqual(other.tabs, [tabs[1].id]);
  assert.ok(!space.tabs.includes(tabs[1].id));
});

test('tabs not looked at for the set hours go to the archive, pinned and active ones stay', () => {
  const { state, tabs, space } = withTabs(4);
  S.pinTab(state, tabs[0].id);
  const now = 1000 + 13 * HOUR;
  S.activateTab(state, tabs[3].id, now);
  const gone = S.archiveStale(state, now);
  assert.deepEqual(gone.sort(), [tabs[1].id, tabs[2].id].sort());
  assert.deepEqual(space.pinned, [tabs[0].id]);
  assert.deepEqual(space.tabs, [tabs[3].id]);
  assert.equal(state.archive.length, 2);
});

test('archiving after 0 hours means never', () => {
  const { state } = withTabs(2);
  state.settings.archiveAfterHours = 0;
  assert.deepEqual(S.archiveStale(state, 1e15), []);
});

test('reopening the last closed tab brings it back into its space', () => {
  const { state, tabs } = withTabs(2);
  const work = S.addSpace(state, 'Work');
  const t = S.openTab(state, 'https://work.org/', { spaceId: work.id });
  S.closeTab(state, t.id);
  S.switchSpace(state, S.activeSpace(state).id);
  const back = S.reopenLastClosed(state);
  assert.equal(back.url, 'https://work.org/');
  assert.equal(S.spaceOfTab(state, back.id).id, work.id);
  assert.equal(state.archive.length, 0);
});

test('split view shows two tabs while one of them is active', () => {
  const { state, tabs, space } = withTabs(3);
  S.setSplit(state, tabs[2].id, tabs[0].id);
  assert.deepEqual(S.visibleTabs(state), [tabs[2].id, tabs[0].id]);
  S.activateTab(state, tabs[0].id);
  assert.deepEqual(S.visibleTabs(state), [tabs[2].id, tabs[0].id]);
  S.activateTab(state, tabs[1].id);
  assert.deepEqual(S.visibleTabs(state), [tabs[1].id]);
  S.closeTab(state, tabs[0].id);
  assert.equal(space.split, null);
});

test('removing a space archives its tabs; the last space stays', () => {
  const state = S.createState();
  const home = S.activeSpace(state);
  assert.deepEqual(S.removeSpace(state, home.id), []);
  const work = S.addSpace(state, 'Work');
  const t = S.openTab(state, 'https://w.org/', { spaceId: work.id });
  assert.deepEqual(S.removeSpace(state, work.id), [t.id]);
  assert.equal(state.spaces.length, 1);
  assert.equal(state.activeSpaceId, home.id);
  assert.equal(state.archive[0].url, 'https://w.org/');
});

test('a saved state loads back the same, and broken parts are repaired', () => {
  const { state, tabs } = withTabs(3);
  S.pinTab(state, tabs[0].id);
  S.setSplit(state, tabs[1].id, tabs[2].id);
  const loaded = S.loadState(JSON.parse(JSON.stringify(S.serialize(state))));
  assert.deepEqual(loaded.spaces, state.spaces);
  assert.deepEqual(loaded.tabs, state.tabs);

  const broken = S.serialize(state);
  broken.spaces[0].tabs.push('missing', tabs[1].id); // unknown id and a duplicate
  broken.spaces[0].activeTabId = 'gone';
  broken.settings = { archiveAfterHours: 2 };
  const fixed = S.loadState(broken);
  assert.deepEqual(fixed.spaces[0].tabs, state.spaces[0].tabs);
  assert.ok(fixed.spaces[0].activeTabId);
  assert.equal(fixed.settings.archiveAfterHours, 2);
  assert.equal(fixed.settings.sidebarWidth, S.DEFAULT_SETTINGS.sidebarWidth);

  assert.equal(S.loadState(null).spaces.length, 1);
  assert.equal(S.loadState({ spaces: [] }).spaces.length, 1);
});

test('back to the last space toggles between the two most recent', () => {
  const state = S.createState(); // Home
  const home = S.activeSpace(state);
  const kstw = S.addSpace(state, 'KStW');
  const yt = S.addSpace(state, 'YouTube Channel');
  S.switchSpace(state, kstw.id);
  S.toggleLastSpace(state);
  assert.equal(state.activeSpaceId, yt.id);
  S.toggleLastSpace(state);
  assert.equal(state.activeSpaceId, kstw.id);
  // opening a tab in another space counts as going there
  const t = S.openTab(state, 'https://h.org/', { spaceId: home.id, background: true });
  S.activateTab(state, t.id);
  S.toggleLastSpace(state);
  assert.equal(state.activeSpaceId, kstw.id);
});

test('number keys: the areas 1 to 8 in order, Home always 9', () => {
  const state = S.createState(); // Home first
  const home = S.activeSpace(state);
  const a = S.addSpace(state, 'KStW');
  const b = S.addSpace(state, 'Farmer Coalition');
  const n = S.spaceNumbers(state);
  assert.equal(n.get(a.id), 1);
  assert.equal(n.get(b.id), 2);
  assert.equal(n.get(home.id), 9);
  assert.equal(S.spaceForNumber(state, 9).id, home.id);
  assert.equal(S.spaceForNumber(state, 2).id, b.id);
  assert.equal(S.spaceForNumber(state, 5), null);
});

test('whether the sidebar is hidden is saved and survives a restart', () => {
  const state = S.createState();
  assert.equal(state.settings.sidebarHidden, false);
  state.settings.sidebarHidden = true;
  const loaded = S.loadState(JSON.parse(JSON.stringify(S.serialize(state))));
  assert.equal(loaded.settings.sidebarHidden, true);
  assert.equal(S.loadState({ spaces: [] }).settings.sidebarHidden, false);
});

test('alignAreas: areas become spaces in the brain order, other spaces go to the archive, Home is last', () => {
  const state = S.createState();
  const mine = S.addSpace(state, 'Reading');
  const tab = S.openTab(state, 'https://read.org/', { spaceId: mine.id });
  const kstw = S.addSpace(state, 'kstw'); // adopted by name, any case
  const removed = [];
  const changed = S.alignAreas(state, [{ name: 'KStW' }, { name: 'Social Life' }], removed);
  assert.equal(changed, true);
  assert.deepEqual(state.spaces.map((s) => s.name), ['KStW', 'Social Life', 'Home']);
  assert.equal(state.spaces[0].id, kstw.id);
  assert.equal(state.spaces[1].id, 'area-social-life');
  assert.deepEqual(removed, [tab.id]);
  assert.ok(state.archive.some((a) => a.url === 'https://read.org/'));
  assert.equal(S.alignAreas(state, [{ name: 'KStW' }, { name: 'Social Life' }]), false);
  assert.equal(S.alignAreas(state, []), false);
  assert.equal(S.activeSpace(state) !== null, true);
});
