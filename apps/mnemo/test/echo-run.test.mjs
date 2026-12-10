import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { publishEcho, publishedEcho } from '../../atlas/echo-publish.mjs';
import { createEchoJob } from '../lib/echo-run.mjs';
import { createServer } from '../server.mjs';

test('Atlas publishes a complete tree, retains history and skips identical trees', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'echo-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const remote = path.join(dir, 'snapshot.git');
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '--bare', '-b', 'main', remote);
  const cacheDir = path.join(dir, 'cache.git');
  const options = { remote, cacheDir, validate: async () => {} };
  await assert.rejects(publishedEcho(cacheDir), { statusCode: 503 });
  const render = name => output => fs.writeFile(path.join(output, name), 'fixture');
  const first = await publishEcho(render('old.md'), options);
  assert.deepEqual(await publishedEcho(cacheDir), { sha: first.sha, files: ['old.md'] });
  assert.equal((await publishedEcho(cacheDir, 'old.md')).text, 'fixture');
  for (const name of ['../foo.md', 'a:foo.md', '/foo.md', '.git/config.md', 'raw.dat']) {
    await assert.rejects(publishedEcho(cacheDir, name), { statusCode: 400 });
  }
  assert.deepEqual(await publishEcho(render('old.md'), options), { same: true, sha: first.sha });
  const second = await publishEcho(render('new.md'), options);
  assert.equal(git('--git-dir', remote, 'rev-parse', 'main^'), first.sha);
  assert.equal(git('--git-dir', remote, 'ls-tree', '--name-only', 'main'), 'new.md');
  await assert.rejects(publishEcho(async output => {
    await render('incomplete.md')(output);
    assert.deepEqual(await publishedEcho(cacheDir), { sha: second.sha, files: ['new.md'] });
    throw new Error('render failed');
  }, options), /render failed/);
  let checks = 0;
  await assert.rejects(publishEcho(render('private.md'), { remote, validate: async () => {
    if (++checks === 2) throw new Error('visibility changed');
  } }), /visibility changed/);
  assert.equal(git('--git-dir', remote, 'rev-parse', 'main'), second.sha);
  assert.deepEqual(await publishedEcho(cacheDir), { sha: second.sha, files: ['new.md'] });
  // Two coordinators can start with the same parent. The stale push must leave the winner intact.
  let winner;
  await assert.rejects(publishEcho(async output => {
    winner = await publishEcho(render('winner.md'), options);
    await render('stale.md')(output);
  }, options));
  assert.equal(git('--git-dir', remote, 'rev-parse', 'main'), winner.sha);
});

test('manual runs join startup, retry after failure and expose the last success', async () => {
  let attempts = 0;
  const job = createEchoJob({ publish: async () => {
    if (++attempts === 1) throw new Error('source unavailable');
    return { same: false, sha: 'abc' };
  } });
  job.start();
  try {
    const active = job.run();
    assert.equal(active, job.run());
    await assert.rejects(active, /source unavailable/);
    assert.equal(job.status.error, 'source unavailable');
    await job.run();
    job.setIntervalMinutes(5);
    assert.equal(job.status.intervalMinutes, 5);
    assert.equal(attempts, 2);
    assert.equal(job.status.sha, 'abc');
    assert.equal(job.status.error, null);
    assert.equal(job.status.running, false);
  } finally { job.stop(); }
});

test('Mnemo forwards only the viewer operations to Atlas without needing a vault', async t => {
  const upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.end(JSON.stringify({ url: req.url, method: req.method, body }));
  });
  async function listen(server) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    return 'http://127.0.0.1:' + server.address().port;
  }
  const atlasUrl = await listen(upstream);
  const base = await listen(createServer({ atlasUrl, vaultDir: 'unused' }));
  for (const [operation, method] of [['tree', 'GET'], ['file?path=a.md', 'GET'], ['status', 'GET'],
    ['update', 'POST'], ['settings', 'GET'], ['settings', 'PUT']]) {
    const url = '/api/echo/' + operation;
    const body = method === 'PUT' ? '{"intervalMinutes":5}' : undefined;
    const result = await fetch(base + url, { method, body });
    assert.deepEqual(await result.json(), { url, method, body: body || '' });
  }
  assert.equal((await fetch(base + '/api/echo/file', { method: 'PUT' })).status, 405);
});
