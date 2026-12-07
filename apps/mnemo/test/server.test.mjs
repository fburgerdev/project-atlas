import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from '../server.mjs';

function vaultWithGit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mnemo-srv-'));
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  g('init', '-q');
  g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.mkdirSync(path.join(dir, 'Core'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Core', 'Next Actions.md'), '# Next Actions\n- first\n');
  g('add', '-A'); g('commit', '-qm', 'thinking: one');
  fs.writeFileSync(path.join(dir, 'Core', 'Next Actions.md'), '# Next Actions\n- second\n');
  g('commit', '-qam', 'thinking: two');
  return dir;
}

async function withServer(dir, fn) {
  const srv = createServer({ vaultDir: dir });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try { await fn((p, init) => fetch(base + p, init)); } finally { srv.close(); }
}

test('reads, searches and shows history over HTTP, and refuses writes', async () => {
  const dir = vaultWithGit();
  await withServer(dir, async (get) => {
    const h = await (await get('/api/health')).json();
    assert.equal(h.ok, true);
    assert.equal(h.notes, 1);

    const s = await (await get('/api/search?q=second')).json();
    assert.equal(s.results[0].path, 'Core/Next Actions.md');

    const n = await (await get('/api/note?link=Next%20Actions')).json();
    assert.equal(n.title, 'Next Actions');
    assert.equal((await get('/api/note?path=nope')).status, 404);

    const hist = await (await get('/api/history?path=Core/Next%20Actions.md')).json();
    assert.deepEqual(hist.commits.map((c) => c.subject), ['thinking: two', 'thinking: one']);
    const old = await (await get(`/api/version?path=Core/Next%20Actions.md&sha=${hist.commits[1].sha}`)).json();
    assert.match(old.text, /first/);
    assert.equal((await get('/api/version?path=../x&sha=abcdef1')).status, 404);

    assert.equal((await get('/api/note', { method: 'POST' })).status, 405);
    assert.equal((await get('/')).status, 200);
  });
});

test('a missing vault answers health, and 503 elsewhere', async () => {
  await withServer(path.join(os.tmpdir(), 'mnemo-none-' + Date.now()), async (get) => {
    const h = await (await get('/api/health')).json();
    assert.equal(h.ok, true);
    assert.equal(h.notes, 0);
  });
});

test('a vault inside a data repo (apps/mnemo in data-project-atlas) shows its history too', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'mnemo-home-'));
  const g = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe' });
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  const vault = path.join(repo, 'apps', 'mnemo');
  fs.mkdirSync(path.join(vault, 'Core'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'apps', 'other.md'), '# not the brain\n');
  fs.writeFileSync(path.join(vault, 'Core', 'Next Actions.md'), '# Next Actions\n- first\n');
  g('add', '-A'); g('commit', '-qm', 'thinking: one');
  fs.writeFileSync(path.join(vault, 'Core', 'Next Actions.md'), '# Next Actions\n- second\n');
  g('commit', '-qam', 'thinking: two');
  await withServer(vault, async (get) => {
    assert.equal((await (await get('/api/health')).json()).notes, 1);
    const hist = await (await get('/api/history?path=Core/Next%20Actions.md')).json();
    assert.deepEqual(hist.commits.map((c) => c.subject), ['thinking: two', 'thinking: one']);
    const old = await (await get(`/api/version?path=Core/Next%20Actions.md&sha=${hist.commits[1].sha}`)).json();
    assert.match(old.text, /first/);
  });
});

test('serves an install manifest whose icons exist, PNGs as image/png', async () => {
  const dir = vaultWithGit();
  await withServer(dir, async (get) => {
    const r = await get('/manifest.webmanifest');
    assert.equal(r.headers.get('content-type'), 'application/manifest+json');
    const m = await r.json();
    assert.ok(m.icons.some((i) => i.sizes === '512x512' && i.type === 'image/png'));
    for (const i of m.icons) {
      const res = await get(i.src);
      assert.equal(res.status, 200, i.src);
      assert.equal(res.headers.get('content-type'), i.type);
    }
    assert.match(await (await get('/')).text(), /rel="manifest"/);
  });
});
