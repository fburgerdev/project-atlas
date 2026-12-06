'use strict';
// A quick check that the browser starts and draws: run with
//   APP_BROWSER_DATA=.smoke APP_BROWSER_SMOKE=.smoke/shots npx electron .
// It opens two tabs, pins one, splits them, saves pictures of the window
// parts into the shots folder and quits. Loaded only when APP_BROWSER_SMOKE is set.

const fs = require('node:fs');
const path = require('node:path');

module.exports = function smoke({ app, getWindow, run }) {
  const dir = path.resolve(process.env.APP_BROWSER_SMOKE);
  fs.mkdirSync(dir, { recursive: true });
  const log = [];
  const note = (s) => { log.push(s); fs.writeFileSync(path.join(dir, 'log.txt'), log.join('\n')); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  process.on('uncaughtException', (e) => note('uncaught: ' + e.stack));

  const shoot = async (name) => {
    const win = getWindow();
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
      note('state: ' + JSON.stringify(run('state')));
      note('ok');
    } catch (e) {
      note('failed: ' + e.stack);
    }
    app.quit();
  })();
};
