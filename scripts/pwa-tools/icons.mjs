import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const dirs = process.argv.slice(2);
assert.ok(dirs.length, 'Pass one or more app public directories');
const browser = await chromium.launch({ channel: 'msedge' });
try {
  const page = await browser.newPage();
  for (const dir of dirs) {
    const svg = await readFile(path.join(dir, 'icon.svg'), 'utf8');
    for (const size of [192, 512]) {
      const png = await page.evaluate(async ({ svg, size }) => {
        const image = new Image();
        const sized = svg.replace('<svg ', '<svg width="' + size + '" height="' + size + '" ');
        image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(sized);
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        canvas.getContext('2d').drawImage(image, 0, 0);
        return canvas.toDataURL('image/png').split(',')[1];
      }, { svg, size });
      await writeFile(path.join(dir, 'icon-' + size + '.png'), Buffer.from(png, 'base64'));
    }
  }
} finally {
  await browser.close();
}
