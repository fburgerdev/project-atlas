import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

async function fixture(t, options) {
  const calls = [];
  const file = { id:'item', path:'group/report.html', revision:2, deleted:false, versions:[{ revision:1, at:'2026-12-10', size:3 }] };
  const state = { folder:'/disk', available:true, files:[file] };
  const store = {
    list:async () => state,
    save:async (path, bytes) => { calls.push(['save', path, bytes]); return { ...file, path }; },
    read:async (id, revision) => Buffer.from(revision ? 'old' : 'current'),
    rename:async (...args) => calls.push(['rename', ...args]),
    restore:async (...args) => calls.push(['restore', ...args]),
    trash:async (...args) => calls.push(['trash', ...args]),
    configure:async (...args) => calls.push(['configure', ...args]),
    scan:async () => calls.push(['scan'])
  };
  const s = createServer(store, options);
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  t.after(() => new Promise(resolve => { s.close(resolve); s.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + s.address().port;
  return { calls, file, base, get:(route, options) => fetch(base + route, options) };
}
test('Hestia upload and current and pinned downloads', async t => {
  const { get, calls, file } = await fixture(t);
  const bytes = Buffer.from([255, 0, 3]);
  const result = await get('/api/files?path=folder%2Fa', {method:'POST', headers:{'content-type':'application/octet-stream'}, body:bytes});
  assert.deepEqual(await result.json(), {id:'item', path:'folder/a', revision:2});
  assert.deepEqual(calls, [['save', 'folder/a', bytes]]);
  const current = await get('/files/item');
  assert.match(current.headers.get('content-disposition'), /attachment/);
  assert.equal(await current.text(), 'current');
  assert.equal(await (await get('/files/item/versions/1')).text(), 'old');
  file.deleted = true;
  assert.equal((await get('/files/item')).status, 404);
});
test('reject foreign origins, simple form posts and untrusted hosts', async t => {
  const { get, calls, base } = await fixture(t);
  for (const [headers, expected] of [
    [{'content-type':'application/json', origin:'https://example.org'},403],
    [{'content-type':'application/json', 'sec-fetch-site':'cross-site'},403],
    [{'content-type':'text/plain'},415]
  ]) assert.equal((await get('/api/scan',{method:'POST',headers})).status, expected, JSON.stringify(headers));
  const [untrusted] = await once(http.get(base + '/api/files', {headers:{host:'example.org'}}), 'response');
  untrusted.resume();
  assert.equal(untrusted.statusCode, 403);
  assert.deepEqual(calls, []);
});
test('proxy access requires the configured Serve identity for reads and writes', async t => {
  const { get, calls } = await fixture(t, { ownerLogin: 'owner@example.test' });
  for (const login of ['', 'other@example.test', 'owner@example.test']) {
    const headers = { 'x-forwarded-proto':'https', 'content-type':'application/json' };
    if (login) headers['tailscale-user-login'] = login;
    const expected = login === 'owner@example.test' ? 200 : 403;
    for (const route of ['/files/item','/files/item/versions/1']) assert.equal((await get(route, {headers})).status, expected);
    assert.equal((await get('/api/scan', {method:'POST', headers})).status, expected);
  }
  assert.deepEqual(calls, [['scan']]);
});
test('browser operations reach the store and all UI assets load', async t => {
  const { get, calls } = await fixture(t);
  for (const route of ['/', '/app.js', '/style.css', '/icon.svg','/tokens.css','/components.css','/api/health','/api/files']) assert.equal((await get(route)).status, 200);
  for (const [route, body] of [['scan',{}], ['files/item/rename',{path:'b'}], ['files/item/trash',{}], ['files/item/restore',{revision:1}]]) {
    assert.equal((await get('/api/' + route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).status,200);
  }
  assert.deepEqual(calls,[['scan'],['rename','item','b'],['trash','item'],['restore','item',1]]);
});

test('real collection preserves links across saves, rename, delete and restore', {
  skip: existsSync(new URL('../store.mjs', import.meta.url)) ? false : 'Separate storage worktree has not merged yet'
}, async t => {
  const { openStore } = await import('../store.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'ktesios-browser-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const folder = path.join(root, 'files');
  await mkdir(folder, {mode:0o700});
  await writeFile(path.join(folder, 'manual.txt'), 'original');
  const server = createServer(await openStore(path.join(root, 'state')));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = async (route, data) => {
    const r = await fetch(base + route, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(data)});
    const result = await r.json();
    assert.equal(r.status, 200, result.error);
    return result;
  };
  await post('/api/folder', {folder});
  const {files:[initial]} = await post('/api/scan', {});
  const upload = await fetch(base + '/api/files?path=manual.txt', {method:'POST', headers:{'content-type':'application/octet-stream'}, body:'updated'});
  const saved = await upload.json();
  assert.equal(saved.id, initial.id, saved.error);
  const link = '/files/' + saved.id;
  const pinned = base + link + '/versions/' + initial.revision;
  await post('/api' + link + '/rename', {path:'renamed.txt'});
  assert.equal(await (await fetch(base + link)).text(), 'updated');
  assert.equal(await (await fetch(pinned)).text(), 'original');
  await post('/api' + link + '/trash', {});
  assert.equal((await fetch(base + link)).status, 404);
  await post('/api' + link + '/restore', {revision:initial.revision});
  assert.equal(await (await fetch(base + link)).text(), 'original');
});
