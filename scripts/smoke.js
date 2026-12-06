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
  const offscreen = async (name, file, open) => {
    const { BrowserWindow } = require('electron');
    const [w, h] = getWindow().getContentSize();
    const off = new BrowserWindow({ show: false, width: w, height: h, webPreferences: { offscreen: true, preload: paths.preload, sandbox: true, contextIsolation: true } });
    await off.loadFile(path.join(paths.renderer, file));
    if (open) off.webContents.send('open', open);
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
      await offscreen('commandbar', 'overlay.html', { mode: 'command', target: 'new', text: 'wiki', color: '#7aa8ff' });
      note('state: ' + JSON.stringify(run('state')));
      note('ok');
    } catch (e) {
      note('failed: ' + e.stack);
    }
    app.quit();
  })();
};
