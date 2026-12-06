'use strict';
// A quick check that the browser starts and draws: run with
//   APP_BROWSER_DATA=.smoke APP_BROWSER_SMOKE=.smoke/shots npx electron .
// It opens two tabs, pins one, splits them, saves pictures of the window
// parts into the shots folder and quits. Loaded only when APP_BROWSER_SMOKE is set.

const fs = require('node:fs');
const path = require('node:path');

module.exports = function smoke({ app, getWindow, run, paths }) {
  const dir = path.resolve(process.env.APP_BROWSER_SMOKE);
  fs.mkdirSync(dir, { recursive: true });
  const log = [];
  const note = (s) => { log.push(s); fs.writeFileSync(path.join(dir, 'log.txt'), log.join('\n')); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  process.on('uncaughtException', (e) => note('uncaught: ' + e.stack));

  const shoot = async (name) => {
    const win = getWindow();
    try {
      const { desktopCapturer } = require('electron');
      const [w, h] = win.getSize();
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: Math.round(w * 1.25), height: Math.round(h * 1.25) } });
      const mine = sources.find((s) => s.id === win.getMediaSourceId());
      if (mine) fs.writeFileSync(path.join(dir, `${name}-window.png`), mine.thumbnail.toPNG());
      else note('  window: not found among sources');
    } catch (e) {
      note('  window: no picture (' + e.message + ')');
    }
    const parts = [['sidebar', win.webContents], ...win.contentView.children.map((v, i) => [`view${i}`, v.webContents])];
    note(`${name}: visible ${win.isVisible()}, ${parts.length} parts, bounds ${JSON.stringify(win.contentView.children.map((v) => v.getBounds()))}`);
    for (const [part, wc] of parts) {
      note(`  ${part}: ${wc.getURL()} "${wc.getTitle()}" loading=${wc.isLoading()}`);
      try {
        const img = await wc.capturePage();
        fs.writeFileSync(path.join(dir, `${name}-${part}.png`), img.toPNG());
      } catch (e) {
        note(`  ${part}: no picture (${e.message})`);
      }
    }
  };

  // Draws one of the browser's own pages off screen, so it can be checked even
  // when the display is locked. Page views are not part of it.
  const offscreen = async (name, file, open, query, js) => {
    const { BrowserWindow } = require('electron');
    const [w, h] = getWindow().getContentSize();
    const off = new BrowserWindow({ show: false, width: w, height: h, webPreferences: { offscreen: true, preload: paths.preload, sandbox: true, contextIsolation: true } });
    await off.loadFile(path.join(paths.renderer, file), query ? { query } : undefined);
    if (open) off.webContents.send('open', open);
    if (js) { await wait(500); await off.webContents.executeJavaScript(js); }
    await wait(900);
    const img = await off.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `${name}-offscreen.png`), img.toPNG());
    off.destroy();
  };

  (async () => {
    try {
      await wait(1500);
      run('open', 'https://example.com/');
      await wait(2500);
      run('open', 'https://en.wikipedia.org/wiki/Web_browser');
      await wait(4000);
      run('pinFirst');
      run('splitTwo');
      await wait(1500);
      await shoot('split');
      run('command', 'newTab');
      await wait(800);
      await shoot('command');
      run('closeOverlay');
      run('command', 'find');
      await wait(600);
      await shoot('find');
      await offscreen('sidebar', 'index.html', null);
      // Spaces on a slide: a sideways swipe over the sidebar goes to the next space.
      run('newSpace');
      run('switchFirst');
      await wait(500);
      const base = getWindow().webContents;
      // Synthetic OS input does not reach a window on a locked screen; dispatch the
      // touchpad's wheel events in the page instead, which tests the sidebar's handling.
      await base.executeJavaScript("(async () => { for (let i = 0; i < 6; i++) { document.getElementById('sidebar').dispatchEvent(new WheelEvent('wheel', { deltaX: 25, bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 20)); } })()");
      await wait(600);
      note('swipe in page, fingers left: -> ' + run('activeSpace'));
      await wait(300);
      await base.executeJavaScript("(async () => { for (let i = 0; i < 6; i++) { document.getElementById('sidebar').dispatchEvent(new WheelEvent('wheel', { deltaX: -25, bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 20)); } })()");
      await wait(600);
      note('swipe in page, fingers right: -> ' + run('activeSpace'));
      await offscreen('chips', 'index.html', null);
      // The archive: a closed tab lands there, and the panel folds away by itself once
      // the pointer has left the sidebar.
      run('open', 'https://example.org/');
      await wait(1500);
      run('command', 'closeTab');
      await wait(400);
      await base.executeJavaScript("document.getElementById('archive-btn').click()");
      await wait(300);
      note('archive open: ' + await base.executeJavaScript("!document.getElementById('panel').hidden && document.querySelectorAll('#panel .row.arch').length"));
      await offscreen('archive', 'index.html', null, undefined, "document.getElementById('archive-btn').click()");
      await base.executeJavaScript("document.getElementById('sidebar').dispatchEvent(new MouseEvent('mouseleave'))");
      await wait(700);
      note('archive folded away after leaving: ' + await base.executeJavaScript("document.getElementById('panel').hidden"));
      run('command', 'toggleSidebar');
      run('peek', true);
      await wait(600);
      note('peek after edge: ' + JSON.stringify(run('peekState')));
      const drawer = run('peekContents');
      note('drawer slid in: ' + await drawer.executeJavaScript("document.body.classList.contains('drawer-open')"));
      // Leaving, then coming back within Dot's 320 ms: it stays.
      await drawer.executeJavaScript("document.body.dispatchEvent(new MouseEvent('mouseleave'))");
      await wait(150);
      await drawer.executeJavaScript("document.body.dispatchEvent(new MouseEvent('mouseenter'))");
      await wait(600);
      note('back within the grace, still open: ' + JSON.stringify(run('peekState').peeking));
      // Leaving for good: it slides out and the view leaves the window.
      await drawer.executeJavaScript("document.body.dispatchEvent(new MouseEvent('mouseleave'))");
      await wait(800);
      note('left for good, closed: ' + JSON.stringify(!run('peekState').peeking));
      run('peek', true);
      await wait(400);
      await offscreen('peek', 'index.html', null, { peek: '1' });
      run('peek', false);
      note('peek after leaving: ' + JSON.stringify(run('peekState')));
      run('command', 'toggleSidebar');
      await offscreen('commandbar', 'overlay.html', { mode: 'command', target: 'new', text: 'wiki', color: '#7aa8ff' });
      await offscreen('savebar', 'overlay.html', { mode: 'save-password', host: 'github.com', username: 'florian', update: false, color: '#7aa8ff' });
      await offscreen('passwords', 'overlay.html', { mode: 'passwords', color: '#7aa8ff' });
      run('command', 'passwords');
      await wait(800);
      note('passwords overlay open: ' + JSON.stringify(run('logins')));
      run('closeOverlay');
      // A login, end to end, on a local test page: submit, save, reload, filled in.
      const http = require('node:http');
      const page = '<form action="/done" method="get"><input name="email" type="email"><input name="pw" type="password"><button>Log in</button></form>';
      const server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(req.url.startsWith('/done') ? 'ok' : page); });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const url = 'http://127.0.0.1:' + server.address().port + '/login';
      const tab = run('open', url);
      await wait(1500);
      const wc = run('contents', tab.id);
      await wc.executeJavaScript("document.querySelector('[name=email]').value='test@example.org'; document.querySelector('[name=pw]').value='smoke-pass-123'; document.querySelector('button').click();");
      await wait(1200);
      note('after submit, overlay: ' + run('overlayMode'));
      run('answer', 'save');
      await wait(800);
      note('logins after saving: ' + JSON.stringify(run('logins')));
      wc.loadURL(url);
      await wait(1800);
      const filled = await wc.executeJavaScript("[document.querySelector('[name=email]').value, document.querySelector('[name=pw]').value === 'smoke-pass-123']");
      note('filled after reload: ' + JSON.stringify(filled));
      server.close();
      note('state: ' + JSON.stringify(run('state')));
      note('ok');
    } catch (e) {
      note('failed: ' + e.stack);
    }
    app.quit();
  })();
};
