import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

test('standalone archive rejects stale writes even when paired with an older Hestia', async t => {
  delete process.env.TALOS_LEGACY_EXECUTION;
  const dir = await mkdtemp(path.join(tmpdir(), 'talos-retirement-'));
  const requests = [];
  const plans = [{ id: 'legacy', markdown: '# Saved Markdown', status: 'stuck', canMerge: true, canDelete: true }];
  const upstream = http.createServer((req, res) => {
    requests.push(req.method + ' ' + req.url);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ owner: true, plans }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const app = createServer({ hestia: 'http://127.0.0.1:' + upstream.address().port, directory: dir });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    await Promise.all([app, upstream].map(server => new Promise(resolve => server.close(resolve))));
    await rm(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + app.address().port;
  const inventory = await (await fetch(base + '/api/talos/plans')).json();
  assert.equal(inventory.retired, true);
  assert.equal(inventory.owner, false);
  assert.deepEqual(inventory.plans, plans);
  for (const route of ['/api/talos/policy', '/api/talos/plans/legacy/answer', '/api/talos/plans/legacy/merge',
    '/api/talos/plans/legacy/delete', '/api/talos/plans/legacy/resume']) {
    const response = await fetch(base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(response.status, 410, route);
  }
  // Inspector reads queue behind the response history writes. Drain them before cleanup.
  const history = await fetch(base + '/api/inspector/exchanges');
  assert.equal(history.status, 200);
  await history.json();
  assert.deepEqual(requests, ['GET /api/talos/plans']);
});
