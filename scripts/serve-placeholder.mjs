import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const app = JSON.parse(readFileSync('atlas.json', 'utf8'));
const assets = new Map([
  ['/', ['text/html; charset=utf-8', readFileSync('public/index.html')]],
  ['/icon.svg', ['image/svg+xml', readFileSync('public/icon.svg')]],
  ['/manifest.webmanifest', ['application/manifest+json', readFileSync('public/manifest.webmanifest')]],
  ['/icon-192.png', ['image/png', readFileSync('public/icon-192.png')]],
  ['/icon-512.png', ['image/png', readFileSync('public/icon-512.png')]],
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
