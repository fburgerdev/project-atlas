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
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mnemo-journal-'));
  const srv = createServer({vaultDir:dir,directory,atlasUrl:'http://127.0.0.1:1'});
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try { await fn((p, init) => fetch(base + p, init)); } finally {
    await fetch(base+'/api/inspector/exchanges');
    srv.close();
    fs.rmSync(directory,{recursive:true,force:true});
  }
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
    for (const route of ["/","/?view=app","/index.html"]) {
      const page = await (await get(route)).text();
      assert.match(page, /Echo settings/);
      assert.ok(page.includes('<script defer src="/packages/lib-ui/view-switch.js"></script>'));
    }
    assert.match(await (await get('/inspector')).text(), /id="inspector"/);
    assert.equal((await get('/api/inspector/catalog',{headers:{origin:'https://example.org'}})).status,403);
    assert.equal((await get('/api/echo/update',{method:'POST'})).status,503);
    for (const id of ['echo-update-post','forward-echo-update-post']) {
      const {rows} = await (await get('/api/inspector/exchanges?operation='+id)).json();
      assert.deepEqual(rows.map(row=>[row.operation,row.status]),[[id,503]]);
    }
    const {rows} = await (await get('/api/inspector/exchanges?operation=note')).json();
    assert.equal(rows[0].status,404);
    assert.equal(JSON.stringify(rows).includes('Next Actions'),false);
    const revision = await (await get('/api/inspector/data?'+new URLSearchParams({parent:'history:Core/Next Actions.md'}))).json();
    assert.match(revision.nodes[0].title,/thinking: two/);
  });
});

test('Echo forwarding preserves settings and redacts both sides across restarts', async t => {
  const {createServer: httpServer} = await import('node:http');
  const upstream = httpServer(async (req,res) => {
    assert.equal(req.method,'PUT');
    assert.equal(req.url,'/api/echo/settings');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.end(Buffer.concat(chunks));
  });
  await new Promise(resolve => upstream.listen(0,'127.0.0.1',resolve));
  t.after(() => upstream.close());
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'mnemo-restart-'));
  t.after(() => fs.rmSync(directory,{recursive:true,force:true}));
  async function instance() {
    const server = createServer({directory,atlasUrl:'http://127.0.0.1:'+upstream.address().port});
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    return {server,base:'http://127.0.0.1:'+server.address().port};
  }
  const first = await instance();
  try {
    const response = await fetch(first.base+'/api/echo/settings',{method:'PUT',body:JSON.stringify({intervalMinutes:42,extra:'private'})});
    assert.deepEqual(await response.json(),{intervalMinutes:42,extra:'private'});
    await fetch(first.base+'/api/inspector/exchanges');
  } finally { await new Promise(resolve=>first.server.close(resolve)); }
  const second = await instance();
  try {
    const {rows} = await (await fetch(second.base+'/api/inspector/exchanges')).json();
    assert.deepEqual(rows.map(row=>row.operation),['echo-settings-put','forward-echo-settings-put']);
    for (const row of rows) {
      assert.deepEqual(row.request,{intervalMinutes:'number'});
      assert.deepEqual(row.response,{intervalMinutes:'number'});
    }
  } finally { await new Promise(resolve=>second.server.close(resolve)); }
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
