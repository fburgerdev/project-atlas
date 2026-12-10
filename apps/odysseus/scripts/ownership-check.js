'use strict';
// Run with electron scripts/ownership-check.js. Only a temporary profile is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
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
  const endpointFile = path.join(dir, 'data', 'control', 'hestia-endpoint');
  await until(() => fs.existsSync(endpointFile));
  const endpoint = JSON.parse(fs.readFileSync(endpointFile));
  const request = body => new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: endpoint.socketPath, method: 'POST', path: '/',
      headers: { authorization: 'Bearer ' + endpoint.token, 'content-type': 'application/json' },
    }, async res => {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() });
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
  const list = async () => JSON.parse((await request({ action: 'list' })).body).tabs;
  assert.deepEqual(await list(), []);
  assert.equal(win.isVisible(), false);
  const send = (name, data) => win.webContents.executeJavaScript('browser.send(' + JSON.stringify(name) + ',' + JSON.stringify(data) + ')');
  const readOnly = () => win.webContents.executeJavaScript('browser.initial().then(s => s.readOnly)');
  await wc.executeJavaScript("history.pushState({}, '', '#live'); window.scrollTo(0, 420); window.liveMarker = 17;");
  const entries = wc.navigationHistory.getAllEntries();
  await send('handoffTab', { tabId: tab.id });
  await until(readOnly);
  const [{ handle }] = await list();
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
  assert.deepEqual(await list(), []);
  await send('handoffTab', { tabId: tab.id });
  await until(readOnly);
  const [fresh] = await list();
  assert.notEqual(fresh.handle, handle);
  const server = http.createServer((_req, res) => res.end('local navigation check'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  // Exercise the real IPC handlers without putting a native window on the tester's desktop.
  const activation = [];
  let minimized = true;
  win.isMinimized = () => minimized;
  win.restore = () => { activation.push('restore'); minimized = false; };
  win.focus = () => activation.push('focus');
  assert.equal((await request({ action: 'navigate', handle, url })).status, 400);
  assert.equal((await request({ action: 'navigate', handle: fresh.handle, url })).status, 200);
  assert.equal(wc.getURL(), url);
  assert.deepEqual(activation, []);
  await send('handoffTab', { tabId: tab.id });
  await until(async () => !(await readOnly()));
  assert.equal((await request({ action: 'navigate', handle: fresh.handle, url })).status, 400);
  await send('handoffTab', { tabId: tab.id });
  await until(readOnly);
  const homeUrl = url + 'inbox';
  assert.equal((await request({ action: 'open-home', url: homeUrl })).status, 200);
  assert.deepEqual(activation, ['restore', 'focus']);
  const { space, nav } = await win.webContents.executeJavaScript('browser.initial()');
  assert.equal(space.id, 'home');
  assert.equal(nav.url, homeUrl);
  assert.equal(win.isVisible(), false);
  server.close();
  console.log('Passed hidden-window ownership, navigation, Home selection and restore/focus checks');
  app.exit(0);
})().catch(err => { console.error(err); app.exit(1); });
