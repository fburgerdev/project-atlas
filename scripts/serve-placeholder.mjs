import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pwaAssets } from '../packages/lib-ui/pwa-assets.mjs';

const app = JSON.parse(readFileSync('atlas.json', 'utf8'));
const assets = new Map([
  ...(existsSync('public/manifest.webmanifest') ? pwaAssets(pathToFileURL(resolve('public') + '/')) : []),
  ['/', ['text/html; charset=utf-8', readFileSync('public/index.html')]],
  ['/icon.svg', ['image/svg+xml', readFileSync('public/icon.svg')]],
  ['/packages/lib-ui/tokens.css', ['text/css', readFileSync('../../packages/lib-ui/tokens.css')]],
  ['/api/health', ['application/json', JSON.stringify({ ok: true })]],
]);

createServer((req, res) => {
  const asset = assets.get(req.url.split('?')[0]);
  if (!asset) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': asset[0] });
  res.end(asset[1]);
}).listen(Number(process.env.PORT || app.port), '127.0.0.1');
