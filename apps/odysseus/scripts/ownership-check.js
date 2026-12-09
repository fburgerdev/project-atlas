'use strict';
// Run with electron scripts/ownership-check.js. Only a temporary profile is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow } = require('electron');
const S = require('../src/main/state');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odysseus-ownership-'));
process.env.APP_BROWSER_DATA = dir;
process.env.APP_BROWSER_OWNERSHIP_TEST = '1';
delete process.env.APP_BROWSER_ATLAS;
const page = path.join(dir, 'page.html');
fs.writeFileSync(page, '<body style="height:6000px">Live tab');
const state = S.createState();
const tab = S.openTab(state, pathToFileURL(page).href);
fs.mkdirSync(path.join(dir, 'data'));
fs.writeFileSync(path.join(dir, 'data', 'state.json'), JSON.stringify(state));
require('../src/main/main');

async function until(fn) {
  for (let i = 0; i < 250; i++) {
    const value = await fn();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error('Timed out waiting for the hidden browser');
}

(async () => {
  const win = await until(() => BrowserWindow.getAllWindows()[0]);
  const view = await until(() => win.contentView.children.find(v => v.webContents?.getURL() === tab.url && !v.webContents.isLoading()));
  const wc = view.webContents;
  assert.equal(win.isVisible(), false);
  const send = (name, data) => win.webContents.executeJavaScript('browser.send(' + JSON.stringify(name) + ',' + JSON.stringify(data) + ')');
  const readOnly = () => win.webContents.executeJavaScript('browser.initial().then(s => s.readOnly)');
  await wc.executeJavaScript("history.pushState({}, '', '#live'); window.scrollTo(0, 420); window.liveMarker = 17;");
  const entries = wc.navigationHistory.getAllEntries();
  await send('handoffTab', { tabId: tab.id });
  await until(readOnly);
  const shield = win.contentView.children.at(-1);
  assert.notEqual(shield, view);
  assert.deepEqual(shield.getBounds(), view.getBounds());
  shield.webContents.sendInputEvent({ type: 'mouseWheel', x: 10, y: 10, deltaX: 0, deltaY: 300 });
  await send('command', { name: 'back' });
  await send('closeTab', { tabId: tab.id });
  await send('command', { name: 'reload' });
  await send('handoffTab', { tabId: tab.id });
  await until(async () => !(await readOnly()));
  assert.equal(win.contentView.children.at(-1), view);
  assert.deepEqual(wc.navigationHistory.getAllEntries(), entries);
  assert.deepEqual(await wc.executeJavaScript('[window.liveMarker, scrollY]'), [17, 420]);
  console.log('Passed hidden-window ownership, command, wheel, history and scroll checks');
  app.exit(0);
})().catch(err => { console.error(err); app.exit(1); });
