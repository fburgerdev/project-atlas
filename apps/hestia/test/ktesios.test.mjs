import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hestia-ktesios-'));
process.env.APP_AI_DATA = dir;
const store = await import('../server/store.js');
const { saveToKtesios } = await import('../server/ktesios.js');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const config = { atlas: { url: 'http://localhost:4700' } };
const base = 'http://localhost:4900';
const { id } = store.createThread({ title: 'Storage' });
const name = 'Guide.pdf';
const input = { name, v: 1, path: 'Manuals/Guide #1.pdf' };
const bytes = Buffer.concat([Buffer.from('%PDF- {{secret:iban}}'), Buffer.from([0, 255, 128])]);
delete process.env.ATLAS_URL;
delete process.env.KTESIOS_URL;
function snapshot(name, data) {
  fs.writeFileSync(path.join(store.artifactsDir(id), name), data);
  store.scanArtifacts(id, 'you', { serve: [name] });
}
snapshot(name, bytes);
snapshot(name, Buffer.from('second version'));

test('discovers Ktesios and sends the selected immutable version byte for byte', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push(String(url));
    assert.equal(opts.redirect, 'error');
    if (calls.length === 1) return Response.json({ name: 'ktesios', url: base });
    assert.equal(opts.method, 'POST');
    assert.equal(url.searchParams.get('path'), input.path);
    assert.deepEqual(opts.body, bytes);
    return Response.json({ path: input.path, id: 'file-1', revision: 3 });
  });
  assert.deepEqual(await saveToKtesios(config, id, input), {
    path: input.path, current: base + '/files/file-1', pinned: base + '/files/file-1/versions/3',
  });
  assert.equal(calls[0], config.atlas.url + '/api/discovery/ktesios');
  assert.equal(new URL(calls[1]).origin, base);
});

test('rejects invalid paths, unshown files, mail, protected files and missing revisions before network access', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected upload'));
  snapshot('draft.md', '---\ntype: mail\n---\nBody.');
  snapshot('private.age', 'encrypted');
  fs.writeFileSync(path.join(store.artifactsDir(id), 'unshown.txt'), 'unshown');
  for (const patch of [
    { name: '../work/local.txt' }, { name: 'unshown.txt' }, { name: 'constructor' },
    { name: 'draft.md' }, { name: 'private.age' }, { v: 99 }, { path: '../outside' }, { path: 'C:\\private' },
  ]) await assert.rejects(saveToKtesios(config, id, { ...input, ...patch }), err => [400, 404].includes(err.status));
  assert.equal(fetch.mock.callCount(), 0);
});

test('explains unavailable discovery and unconfigured storage', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await assert.rejects(saveToKtesios(config, id, input), /Install Ktesios/);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(saveToKtesios(config, id, input), /Start Atlas/);
  await assert.rejects(saveToKtesios({ ktesios: { url: base } }, id, input), /storage folder/);
});

test('rejects a snapshot whose flattened filename collides with another shown file', async () => {
  snapshot('manual__page.txt', 'first file');
  fs.mkdirSync(path.join(store.artifactsDir(id), 'manual'));
  snapshot('manual/page.txt', 'second file');
  await assert.rejects(saveToKtesios(config, id, { ...input, name: 'manual__page.txt' }), /version has changed/);
});
