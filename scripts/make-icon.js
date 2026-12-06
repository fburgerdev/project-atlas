'use strict';
// Makes assets/icon.png and assets/icon.ico from assets/icon.svg:
//   npx electron scripts/make-icon.js
// Electron draws the SVG at each size, so small sizes get their own crisp render.

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const SIZES = [16, 24, 32, 48, 64, 128, 256];
const assets = path.join(__dirname, '..', 'assets');

app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(assets, 'icon.svg'), 'utf8');
  const pngs = [];
  const win = new BrowserWindow({ show: false, width: 300, height: 300, useContentSize: true, frame: false, transparent: true, backgroundColor: '#00000000', webPreferences: { offscreen: true } });
  for (const size of SIZES) {
    const html = `<style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`;
    const file = path.join(os.tmpdir(), 'app-browser-icon-' + size + '.html');
    fs.writeFileSync(file, html);
    await win.loadFile(file);
    await new Promise((r) => setTimeout(r, 300));
    const img = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
    const scaled = img.getSize().width === size ? img : img.resize({ width: size, height: size, quality: 'best' });
    pngs.push({ size, data: scaled.toPNG() });
  }
  win.destroy();

  fs.writeFileSync(path.join(assets, 'icon.png'), pngs.find((p) => p.size === 256).data);

  // ICO: a header and one directory entry per size, each holding a PNG.
  const ico = SIZES.filter((s) => s !== 64 && s !== 128).map((s) => pngs.find((p) => p.size === s));
  const head = Buffer.alloc(6);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(ico.length, 4);
  let offset = 6 + 16 * ico.length;
  const dir = ico.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size % 256, 0);
    e.writeUInt8(size % 256, 1);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  fs.writeFileSync(path.join(assets, 'icon.ico'), Buffer.concat([head, ...dir, ...ico.map((i) => i.data)]));
  console.log('icon.png and icon.ico made, sizes', ico.map((i) => i.size).join(','));
  app.quit();
});
