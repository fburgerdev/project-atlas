'use strict';
// The command bar's list: what was typed (go or search), then open tabs,
// then history and archive entries that match every word typed.

const { resolveInput, searchUrl, displayUrl } = require('./url');

function score(entry, words) {
  const title = (entry.title || '').toLowerCase();
  const url = (entry.url || '').toLowerCase();
  const host = displayUrl(entry.url || '').toLowerCase();
  let s = 0;
  for (const w of words) {
    if (host.startsWith(w)) s += 6;
    else if (title.startsWith(w) || title.includes(' ' + w)) s += 4;
    else if (title.includes(w)) s += 2;
    else if (url.includes(w)) s += 1;
    else return 0;
  }
  return s;
}

// A space whose name starts with what was typed, word by word: "kst" is KStW,
// "farm co" is Farmer Coalition.
function spaceMatches(name, words) {
  const parts = name.toLowerCase().split(/\s+/);
  return words.every((w, i) => (parts[i] || '').startsWith(w)) || (words.length === 1 && parts.some((p) => p.startsWith(words[0])));
}

function suggest(query, { tabs = [], history = [], archive = [], spaces = [], engine, limit = 8 } = {}) {
  const text = String(query || '').trim();
  const out = [];
  // Spaces come first, so typing a few letters and Enter jumps there.
  const typed = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (typed.length) {
    for (const s of spaces) {
      if (spaceMatches(s.name, typed)) out.push({ kind: 'space', spaceId: s.id, title: s.name, color: s.color, url: '' });
    }
  }
  const target = resolveInput(text, engine);
  if (target) {
    const isSearch = target === searchUrl(text, engine);
    out.push({ kind: isSearch ? 'search' : 'go', url: target, title: text });
  }
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const seen = new Set(out.map((o) => o.url));
  const ranked = (list, kind, bonus) =>
    list
      .map((e) => ({ e, s: words.length ? score(e, words) : 1 }))
      .filter((x) => x.s > 0)
      .map((x) => ({ ...x, s: x.s + bonus + Math.min(3, Math.log2(1 + (x.e.visits || 0))) }))
      .map((x) => ({ kind, url: x.e.url, title: x.e.title || displayUrl(x.e.url), tabId: x.e.id, favicon: x.e.favicon || null, s: x.s }));
  const candidates = [
    ...ranked(tabs, 'tab', 3),
    ...ranked(words.length ? history : [], 'history', 0),
    ...ranked(words.length ? archive : [], 'archive', -0.5),
  ].sort((a, b) => b.s - a.s);
  for (const c of candidates) {
    if (out.length >= limit) break;
    if (c.kind !== 'tab' && seen.has(c.url)) continue;
    seen.add(c.url);
    const { s, ...item } = c;
    out.push(item);
  }
  return out;
}

module.exports = { suggest };
