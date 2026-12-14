import test from 'node:test';
import {headlessResult} from '../../../scripts/headless-result.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { readFile, mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { linkAddress } from '../public/markdown.js';
import { publishedEcho, publishEcho } from '../../atlas/echo-publish.mjs';
import { createEchoJob } from '../lib/echo-run.mjs';

test('relative file links stay in the published tree', () => {
  const files = new Set(['Core/A.md', 'Work/X #1.md']);
  assert.equal(linkAddress('../Work/X%20%231.md#here', 'Core/A.md', files), '#Work/X%20%231.md#here');
  for (const raw of ['javascript:alert(1)', '//outside', '../../Core/A.md', 'bad%']) {
    assert.equal(linkAddress(raw, 'Core/A.md', files), null);
  }
});

async function exercise() {
  const by = id => document.getElementById(id);
  async function until(fn) {
    for (let i = 0; i < 750; i++) {
      if (fn()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error('Timed out waiting for ' + fn + ' · ' + by('status').textContent + ' · ' + by('note').textContent);
  }
  try {
    await until(() => by('note').textContent.includes('no Markdown'));
    by('update').click();
    await until(() => by('update').disabled && by('status').textContent.includes('Updating'));
    await until(() => by('note').querySelector('a'));
    by('note').querySelector('a').click();
    await until(() => by('note').querySelector('h1')?.textContent === 'First');
    if (by('note').querySelector('img,script, a[href^="javascript"]')) throw Error('unsafe content');
    const search = term => {
      by('find').value = term;
      by('find').dispatchEvent(new Event('input'));
    };
    search('cOrE/');
    if (!by('tree').hidden || by('matches').querySelectorAll('a').length !== 1 ||
        by('matches').querySelector('a').hash !== '#Core/Note.md') throw Error('folder search failed');
    search('not-a-match');
    if (by('matches').querySelector('a')) throw Error('stale search result');
    search('');
    if (by('tree').hidden || !by('matches').hidden || by('path').textContent !== 'Core/Note.md')
      throw Error('clearing search lost the reader position');
    history.back();
    await until(() => by('path').textContent === 'README.md' && by('note').querySelector('a'));
    by('note').querySelector('a').click();
    await until(() => by('path').textContent === 'Core/Note.md');
    by('update').click();
    await until(() => by('note').querySelector('h1')?.textContent === 'Second');
    by('update').click();
    await until(() => by('status').textContent.includes('up to date'));
    by('update').click();
    await until(() => by('status').textContent.includes('publish refused'));
    if (by('note').querySelector('h1').textContent !== 'Second') throw Error('lost last publication');
    by('settings').click();
    await until(() => by('minutes').value === '60');
    by('minutes').value = '12'; by('save').click();
    await until(() => !by('dialog').open);
    by('settings').click();
    await until(() => by('minutes').value === '12');
    by('minutes').value = '20'; by('save').click();
    await until(() => by('feedback').textContent.includes('ATLAS_ECHO_INTERVAL_MINUTES'));
    if (!by('dialog').open) throw Error('settings error hidden');
    document.body.dataset.result = 'passed';
  } catch (e) { document.body.dataset.result = e.message; }
  finally { await fetch('/finished',{method:'POST',body:document.body.dataset.result}); }
}

const browser = [process.env.CHROME_BIN, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  .find(p => p && existsSync(p));

test('headless reader handles empty, navigation, publication, failure and persisted settings', { skip: !browser && 'Chromium unavailable' }, async t => {
  const dir = new URL('../public/', import.meta.url);
  const scratch = await mkdtemp(path.join(tmpdir(), 'echo-viewer-git-'));
  t.after(() => rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const remote = path.join(scratch, 'remote.git'), cacheDir = path.join(scratch, 'cache.git');
  await promisify(execFile)('git', ['init', '--bare', remote]);
  let release, updates = 0;
  const publish = () => publishEcho(async out => {
    if (updates === 4) throw Error('publish refused');
    if (!updates) return writeFile(path.join(out, 'metadata.txt'), 'Empty Markdown tree');
    await mkdir(path.join(out, 'Core'));
    await writeFile(path.join(out, 'README.md'), '[Note](Core/Note.md)');
    await writeFile(path.join(out, 'Core/Note.md'), '# ' + (updates === 1 ? 'First' : 'Second') +
      '\n<img src=x onerror=alert(1)>\n[unsafe](javascript:alert%281%29)');
  }, { remote, cacheDir, validate: async () => {} });
  const job = createEchoJob({ publish, now: () => updates * 300_000 });
  await job.run();
  const done = new Promise(resolve => { release = resolve; });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const json = (body, code = 200) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (url.pathname === '/') {
      const index = await readFile(new URL('index.html', dir), 'utf8');
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(index.replace('</body>', '<script src="/exercise.js" defer></script></body>'));
    }
    if (req.url === '/finished' && req.method==='POST') {
      let result='';
      for await(const chunk of req) result+=chunk;
      release(result);
      return res.end();
    }
    if (req.url === '/exercise.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end('(' + exercise + ')()');
    if (req.url === '/api/echo/tree') return json(await publishedEcho(cacheDir));
    if (req.url === '/api/echo/status') return json(job.status);
    if (req.url === '/api/echo/update' && req.method === 'POST') {
      updates++;
      try { return json(await job.run()); }
      catch (error) { return json({ error: error.message }, 500); }
    }
    if (url.pathname === '/api/echo/file') {
      const name = url.searchParams.get('path');
      return json(await publishedEcho(cacheDir, name));
    }
    if (url.pathname === '/api/echo/settings') {
      if (req.method === 'PUT') {
        let body = ''; for await (const chunk of req) body += chunk;
        if (job.status.intervalMinutes === 12) return json({ error: 'interval set by ATLAS_ECHO_INTERVAL_MINUTES' }, 409);
        job.setIntervalMinutes(JSON.parse(body).intervalMinutes);
      }
      return json({ intervalMinutes: job.status.intervalMinutes });
    }
    if (/^\/(vendor\/)?[\w.-]+\.(js|css|svg)$/.test(req.url)) {
      const type = req.url.endsWith('.js') ? 'text/javascript' : req.url.endsWith('.css') ? 'text/css' : 'image/svg+xml';
      return res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(req.url.slice(1), dir)));
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { release(); server.close(); });
  const profile = await mkdtemp(path.join(tmpdir(), 'mnemo-viewer-'));
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const result=await headlessResult(browser,['--disable-gpu','--disable-background-networking',
    '--no-first-run', ...((process.getuid?.() === 0) ? ['--no-sandbox'] : []), '--user-data-dir=' + profile,
    'http://127.0.0.1:' + server.address().port],done);
  assert.equal(result,'passed');
});
