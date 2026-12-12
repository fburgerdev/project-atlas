import { supervise } from '../atlas/client/supervise.mjs';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const pages = new Map([
  ['/', ['text/html; charset=utf-8', readFileSync(new URL('./public/index.html', import.meta.url))]],
  ['/icon.svg', ['image/svg+xml', readFileSync(new URL('./public/icon.svg', import.meta.url))]],
  ['/manifest.webmanifest', ['application/manifest+json', readFileSync(new URL('./public/manifest.webmanifest', import.meta.url))]],
  ['/icon-192.png', ['image/png', readFileSync(new URL('./public/icon-192.png', import.meta.url))]],
  ['/icon-512.png', ['image/png', readFileSync(new URL('./public/icon-512.png', import.meta.url))]],
]);

supervise(createServer((req, res) => {
  const page = pages.get(req.url.split('?')[0]);
  if (!page) return res.writeHead(404).end();
  if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405, { Allow: 'GET, HEAD' }).end();
  res.writeHead(200, { 'Content-Type': page[0] });
  res.end(req.method === 'HEAD' ? undefined : page[1]);
})).listen(Number(process.env.PORT || 4740), process.env.HOST || '127.0.0.1');
