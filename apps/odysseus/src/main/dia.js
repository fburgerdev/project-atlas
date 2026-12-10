'use strict';
// Reads an export of Dia's (or Arc's) sidebar written as Markdown:
//   # Space            a space
//   ## Favorites       its pinned tabs
//   ## Tabs            its tabs; ### headings inside are folders, taken as plain tabs
//   - https://…        one tab
// and adds it to the state: a space of the same name is filled, not doubled, and an
// address already in that space is skipped.

const S = require('./state');

function parseDiaExport(text) {
  const spaces = [];
  let space = null;
  let list = 'tabs';
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    let m;
    if ((m = /^#\s+(.+)$/.exec(line))) {
      space = { name: m[1].trim(), pinned: [], tabs: [] };
      spaces.push(space);
      list = 'tabs';
    } else if ((m = /^##\s+(.+)$/.exec(line))) {
      list = /favou?rites|pinned/i.test(m[1]) ? 'pinned' : 'tabs';
    } else if ((m = /^[-*]\s+(?:\[[^\]]*\]\()?(https?:\/\/[^\s)]+)\)?/.exec(line)) && space) {
      space[list].push(m[1]);
    }
  }
  return spaces;
}

function importDia(state, text, now = Date.now()) {
  const counts = { spaces: 0, pinned: 0, tabs: 0, skipped: 0 };
  const keepActive = state.activeSpaceId;
  for (const d of parseDiaExport(text)) {
    const space = S.getSpace(state, 'home');
    const area = d.name.toLowerCase();
    const known = new Set(Object.values(state.tabs)
      .filter((t) => (t.legacySpace?.name || 'Home').toLowerCase() === area)
      .flatMap((t) => [t.url, t.pinnedUrl]));
    const add = (url) => {
      const tab = S.openTab(state, url, { spaceId: space.id, background: true, now });
      if (area !== 'home') tab.legacySpace = { id: null, name: d.name };
      return tab;
    };
    for (const url of d.pinned) {
      if (known.has(url)) { counts.skipped += 1; continue; }
      known.add(url);
      const tab = add(url);
      S.pinTab(state, tab.id);
      counts.pinned += 1;
    }
    // openTab puts each new tab on top, so add them last to first to keep Dia's order
    const fresh = d.tabs.filter((url) => {
      if (known.has(url)) { counts.skipped += 1; return false; }
      known.add(url);
      return true;
    });
    for (const url of fresh.reverse()) {
      add(url);
      counts.tabs += 1;
    }
    if (!space.activeTabId) space.activeTabId = S.orderedTabs(space)[0] || null;
  }
  state.activeSpaceId = keepActive;
  return counts;
}

module.exports = { parseDiaExport, importDia };
