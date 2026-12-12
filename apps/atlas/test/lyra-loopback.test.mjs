import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { test } from 'node:test';
import { appRelays } from '../app-relay.mjs';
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
  let owner = 'hub';
  const errors = [];
  const listener = appRelays({owner:() => owner,log:(...args) => errors.push(args),
    async request(peer,{headers,body}) {
      assert.equal(peer,'hub');
      assert.equal(headers.cookie,undefined);
      assert.equal(headers['x-atlas-service'],'lyra');
      const path = Buffer.from(headers['x-atlas-path'],'base64url').toString();
      if (body) return new Response(await new Response(body).text(),{status:201});
      return new Response(path,{status:headers.range ? 206 : 200});
    }});
  t.after(async () => { await listener.close(); if (worker.listening) await stop(); });
  await listener.set('lyra',port);
  assert.match(errors[0][1], /EADDRINUSE/);
  assert.equal(await (await visit()).text(), bookmark);
  await stop();
  await listener.set('lyra',port);
  assert.equal(await (await visit()).text(), bookmark);
  const ranged = await visit('/audio',{headers:{cookie:'local-secret',range:'bytes=0-10',host:'localhost:'+port}});
  assert.equal(ranged.status,206);
  assert.equal(ranged.headers.get('x-atlas-loopback'),'lyra');
  const sent = await fetch(base+'/save',{method:'POST',headers:{Origin:base},body:'local edit'});
  assert.equal(sent.status,201);
  assert.equal(await sent.text(),'local edit');
  assert.deepEqual(await inspectService(base), {});
  for (const bad of [{authorization:'Bearer fixture'},{'x-atlas-account':'key'},{forwarded:'for=other'},
    {origin:'https://other.invalid'},{host:'example.test'},{'tailscale-user-login':'spoof'}])
    assert.equal((await visit('/', {headers:bad})).status,403);
  owner = null;
  assert.equal((await visit()).status,503);
  await listener.set('lyra',null);
  await start(port);
  assert.equal(await (await visit()).text(), bookmark);
});
