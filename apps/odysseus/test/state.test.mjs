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
  const other = S.getSpace(state, 'hestia');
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
  const work = S.getSpace(state, 'hestia');
  const t = S.openTab(state, 'https://work.org/', { spaceId: work.id });
  S.closeTab(state, t.id);
  S.switchSpace(state, S.activeSpace(state).id);
  const back = S.reopenLastClosed(state);
  assert.equal(back.url, 'https://work.org/');
  assert.equal(S.spaceOfTab(state, back.id).id, 'home');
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

  assert.equal(S.loadState(null).spaces.length, 2);
  assert.equal(S.loadState({ spaces: [] }).spaces.length, 2);
});

test('fixed spaces and explicit handoff keep the original tab and follow it', () => {
  const { state, tabs } = withTabs(2);
  const tab = tabs[0];
  S.pinTab(state, tab.id);
  for (const owner of ['hestia', 'home']) {
    S.handoffTab(state, tab.id);
    assert.equal(S.activeSpace(state).id, owner);
    assert.deepEqual(S.activeSpace(state).pinned, [tab.id]);
    assert.equal(state.tabs[tab.id], tab);
    assert.equal(S.activeSpace(state).activeTabId, tab.id);
  }
  S.switchSpace(state, 'hestia');
  const opened = S.openTab(state, 'https://home.example');
  assert.equal(S.spaceOfTab(state, opened.id).id, 'home');
});

test('whether the sidebar is hidden is saved and survives a restart', () => {
  const state = S.createState();
  assert.equal(state.settings.sidebarHidden, false);
  state.settings.sidebarHidden = true;
  const loaded = S.loadState(JSON.parse(JSON.stringify(S.serialize(state))));
  assert.equal(loaded.settings.sidebarHidden, true);
  assert.equal(S.loadState({ spaces: [] }).settings.sidebarHidden, false);
});

test('legacy membership survives migration, shared pin sync and subsequent reload', () => {
  const old = { activeSpaceId: 'area-math', spaces: [
    { id: 'old-home', name: 'Home', tabs: ['a'] },
    { id: 'area-math', name: 'Math', pinned: ['p'], tabs: ['b'], activeTabId: 'b' },
  ], tabs: { a: { url: 'https://a.org' }, p: { url: 'https://p.org/current', pinnedUrl: 'https://p.org' }, b: { url: 'https://b.org' } } };
  const migrated = S.loadState(old);
  assert.deepEqual(migrated.spaces.map(s => s.name), ['Home', 'Hestia']);
  assert.deepEqual(S.activeSpace(migrated).tabs, ['a', 'b']);
  assert.equal(S.activeSpace(migrated).activeTabId, 'b');
  assert.deepEqual(S.archiveStale(migrated), []);
  const { items, session } = S.splitState(migrated);
  for (const saved of [S.loadState(migrated), S.joinState(items, session)]) {
    assert.equal(saved.tabs.p.pinnedUrl, 'https://p.org');
    assert.equal(saved.tabs.p.url, 'https://p.org/current');
    assert.deepEqual(saved.tabs.p.legacySpace, { id: 'area-math', name: 'Math' });
    assert.deepEqual(saved.tabs.b.legacySpace, saved.tabs.p.legacySpace);
  }
});
