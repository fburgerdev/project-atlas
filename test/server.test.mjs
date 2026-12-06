import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server.mjs';

test('answers the health check and serves the page and icon', async () => {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await (await fetch(base + '/api/health')).json(), { ok: true, app: 'chronos' });
    assert.match(await (await fetch(base + '/')).text(), /Chronos/);
    assert.equal((await fetch(base + '/icon.svg')).headers.get('content-type'), 'image/svg+xml');
    assert.notEqual((await fetch(base + '/%2e%2e/server.mjs')).status, 200);
  } finally { server.close(); }
});
