import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { test } from 'node:test';
import { lyraLoopback } from '../lyra-loopback.mjs';
import { inspectService } from '../running.mjs';

test('the installed app opens its localhost start URL through the network', async () => {
  const root = new URL('../../lyra/public/', import.meta.url);
  const manifest = JSON.parse(await fs.readFile(new URL('manifest.webmanifest', root)));
  const location = new URL(manifest.start_url, 'http://localhost:4800/');
  const events = {};
  const self = { addEventListener: (type, handler) => { events[type] = handler; } };
  vm.runInNewContext(await fs.readFile(new URL('sw.js', root), 'utf8'), { self, location, URL });
  events.fetch({ request: { url: location.href, method: 'GET', mode: 'navigate' },
    respondWith: () => assert.fail('cached shell intercepted navigation') });
});

test('a localhost bookmark follows the worker out and back', async t => {
  const worker = http.createServer((req, res) => res.end(req.url));
  const start = port => new Promise(resolve => worker.listen(port, '127.0.0.1', resolve));
  const stop = () => new Promise(resolve => worker.close(resolve));
  await start(0);
  const port = worker.address().port;
  const bookmark = '/listen/album?q=a%2Fb&order=1';
  const base = 'http://127.0.0.1:' + port;
  const headers = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  const visit = (path = bookmark, extra = {}) => new Promise((resolve, reject) => {
    http.request(base + path, { agent: false, headers, ...extra }, async incoming => {
      const body = [];
      for await (const chunk of incoming) body.push(chunk);
      resolve({ status: incoming.statusCode, headers: new Headers(incoming.headers), text: () => Buffer.concat(body).toString() });
    }).on('error', reject).end();
  });
  let owner = 'https://owner.tail.ts.net';
  const errors = [];
  const listener = lyraLoopback({ port, resolve: () => owner, log: (...args) => errors.push(args) });
  t.after(async () => { await listener.setEnabled(false); if (worker.listening) await stop(); });
  await listener.setEnabled(true);
  assert.match(errors[0][1], /EADDRINUSE/);
  assert.equal(await (await visit()).text(), bookmark);
  await stop();
  await listener.setEnabled(true);
  const away = await visit();
  assert.equal(away.status, 302);
  assert.equal(away.headers.get('location'), owner + bookmark);
  assert.equal(away.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await inspectService(base), {});
  for (const response of [await visit('/%61pi/spotify/callback'), await visit('/?code=private'),
    await visit('/', { method: 'POST' }), await visit('/', { headers: { ...headers, authorization: 'Bearer fixture' } })]) {
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('location'), null);
  }
  for (owner of [null, 'https://unregistered.example', 'http://owner.tail.ts.net']) assert.equal((await visit()).status, 503);
  await listener.setEnabled(false);
  await start(port);
  assert.equal(await (await visit()).text(), bookmark);
});
