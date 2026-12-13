import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { resolveInput, displayUrl } = require('../src/main/url.js');
const { suggest } = require('../src/main/suggest.js');
const { shortcutFor } = require('../src/main/shortcuts.js');
const H = require('../src/main/history.js');

const G = 'https://www.google.com/search?q=%s';

test('typed text becomes an address or a search', () => {
  assert.equal(resolveInput('wikipedia.org', G), 'https://wikipedia.org');
  assert.equal(resolveInput('de.wikipedia.org/wiki/Köln', G), 'https://de.wikipedia.org/wiki/Köln');
  assert.equal(resolveInput('https://example.com/a?b=1', G), 'https://example.com/a?b=1');
  assert.equal(resolveInput('localhost:3000', G), 'http://localhost:3000');
  assert.equal(resolveInput('192.168.1.10', G), 'http://192.168.1.10');
  assert.equal(resolveInput('vegan mensa köln', G), 'https://www.google.com/search?q=vegan%20mensa%20k%C3%B6ln');
  assert.equal(resolveInput('electron', G), 'https://www.google.com/search?q=electron');
  assert.equal(resolveInput('note:thing', G), 'https://www.google.com/search?q=note%3Athing');
  assert.equal(resolveInput('   ', G), null);
  assert.equal(resolveInput('x', 'https://duckduckgo.com/?q=%s'), 'https://duckduckgo.com/?q=x');
});

test('addresses are shortened for the sidebar', () => {
  assert.equal(displayUrl('https://www.example.com/'), 'example.com');
  assert.equal(displayUrl('https://example.com/a/b?c=1'), 'example.com/a/b?c=1');
  assert.equal(displayUrl('about:blank'), 'about:blank');
});

test('the command bar offers the typed action first, then open tabs and history', () => {
  const tabs = [{ id: 't1', url: 'https://github.com/fburgerdev', title: 'GitHub' }];
  const history = [{ url: 'https://gitlab.com/', title: 'GitLab', visits: 3 }, { url: 'https://news.org/', title: 'News', visits: 9 }];
  const out = suggest('git', { tabs, history, engine: G });
  assert.equal(out[0].kind, 'search');
  assert.equal(out[1].kind, 'tab');
  assert.equal(out[1].tabId, 't1');
  assert.ok(out.some((o) => o.url === 'https://gitlab.com/'));
  assert.ok(!out.some((o) => o.url === 'https://news.org/'));

  const go = suggest('github.com', { engine: G });
  assert.equal(go[0].kind, 'go');
  assert.equal(go[0].url, 'https://github.com');
});

test('history keeps one entry per address, newest first', () => {
  const h = [];
  H.addVisit(h, 'https://a.org/', 'A', 1);
  H.addVisit(h, 'https://b.org/', 'B', 2);
  H.addVisit(h, 'https://a.org/', '', 3);
  H.addVisit(h, 'data:text/html,x', 'X', 4);
  assert.deepEqual(h.map((e) => e.url), ['https://a.org/', 'https://b.org/']);
  assert.equal(h[0].visits, 2);
  assert.equal(h[0].title, 'A');
});

test('shortcuts', () => {
  const k = (key, mods = {}) => shortcutFor({ type: 'keyDown', key, ...mods });
  assert.equal(k('t', { control: true }), 'newTab');
  assert.equal(k('T', { control: true, shift: true }), 'reopenClosed');
  assert.equal(k('l', { control: true }), 'editUrl');
  assert.equal(k('w', { control: true }), 'closeTab');
  assert.equal(k('3', { control: true }), 'space3');
  assert.equal(k('Tab', { control: true }), 'nextTab');
  assert.equal(k('Tab', { control: true, shift: true }), 'prevTab');
  assert.equal(k('ArrowLeft', { alt: true }), 'back');
  assert.equal(k('F5'), 'reload');
  assert.equal(k('a'), null);
  assert.equal(k('c', { control: true }), null); // copy stays with the page
  assert.equal(shortcutFor({ type: 'keyUp', key: 't', control: true }), null);
});

test('the command bar offers spaces first, by the start of their name', () => {
  const spaces = [{ id: 's1', name: 'KStW', color: '#7aa8ff' }, { id: 's2', name: 'Farmer Coalition', color: '#f5b75c' }, { id: 's3', name: 'Home', color: '#c3a6ff' }];
  const kst = suggest('kst', { spaces, engine: G });
  assert.equal(kst[0].kind, 'space');
  assert.equal(kst[0].spaceId, 's1');
  assert.equal(suggest('farm co', { spaces, engine: G })[0].spaceId, 's2');
  assert.equal(suggest('coal', { spaces, engine: G })[0].spaceId, 's2');
  assert.equal(suggest('wikipedia', { spaces, engine: G })[0].kind, 'search');
});

test('space keys: Ctrl+Space back to the last space, Alt and a number as in Dot', () => {
  const k = (key, mods = {}) => shortcutFor({ type: 'keyDown', key, ...mods });
  assert.equal(k(' ', { control: true }), 'lastSpace');
  assert.equal(k('4', { alt: true }), 'space4');
  assert.equal(k('9', { control: true }), 'space9');
});

test('private visits and local sensitive matches stay out of history and portable state',()=>{
  const {sensitive,forget}=require('../src/main/privacy.js');
  const S=require('../src/main/state.js');
  const state=S.createState(),history=[];
  const url='https://www.tinder.com/app/';
  assert.ok(sensitive(url));
  assert.equal(sensitive('https://tinder.com.example.org'),false);
  H.addVisit(history,url,'Hidden');
  S.openTab(state,url);
  state.archive=[{url},{url:'https://example.org/',private:true}];
  assert.deepEqual(history,[]);
  for (const saved of [S.serialize(state),S.splitState(state)]) assert.doesNotMatch(JSON.stringify(saved),/tinder|example\.org/);
  const other='https://example.net/';
  H.addVisit(history,other,'Other');
  state.archive.push({url:other});
  forget(history,state.archive,other);
  assert.deepEqual(history,[]);
  assert.equal(state.archive.some(r=>r.url===other),false);
});

test('login redirects finish locally but never become history, pins or restored sessions',()=>{
  const {portableHistory,sensitive}=require('../src/main/privacy.js');
  const history=[];
  for(const url of ['https://user:pass@example.org/','https://example.org/cb?%63ode=unsafe',
    'https://example.org/#access_token=unsafe','https://example.org/#/cb?token=unsafe']) {
    assert.equal(sensitive(url),false);
    H.addVisit(history,url,'Hidden');
    assert.deepEqual(H.loadHistory([{url}]),[]);
    assert.deepEqual(portableHistory([{url}]),[]);
  }
  assert.deepEqual(history,[]);
  const url='https://example.org/path?term=test#section';
  H.addVisit(history,url,url);
  assert.equal(history[0].url,url);
  assert.equal(portableHistory(history)[0].url,'https://example.org/path');
  assert.doesNotMatch(JSON.stringify(portableHistory(history)),/term|section/);
});
