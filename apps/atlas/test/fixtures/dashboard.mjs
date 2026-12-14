import test from 'node:test';
import assert from 'node:assert/strict';
import { headlessResult } from '../../../../scripts/headless-result.mjs';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const browser = [process.env.CHROME_BIN, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

export function dashboardTest(name,hash,script) {
  test(name, { skip: !browser && 'Chromium unavailable' }, async t => {
    const dir = new URL('../../public/', import.meta.url);
    const index = (await readFile(new URL('index.html', dir), 'utf8')).replace(/<link[^>]*https:\/\/[^>]*>/g, '');
    const runner = `<script>${script}</script>`;
    let release;
    const finished = new Promise(resolve => { release = resolve; });
    const server = createServer(async (req, res) => {
      if (req.url === '/') {
        res.setHeader('content-type', 'text/html');
        res.end(index.replace('<script type="module"', runner + '<script type="module"'));
      } else if (req.url === '/finished' && req.method === 'POST') {
        let result = '';
        for await (const part of req) result += part;
        res.end();
        release(result);
      }
      else if (['/app.css', '/lib-ui/tokens.css', '/lib-ui/components.css'].includes(req.url)) {
        res.setHeader('content-type', 'text/css');
        res.end(await readFile(new URL((req.url.startsWith('/lib-ui/') ? '../' : '') + req.url.slice(1), dir)));
      } else if (/^\/[\w-]+\.js$/.test(req.url)) {
        res.setHeader('content-type', 'text/javascript');
        res.end(await readFile(new URL(req.url.slice(1), dir)));
      } else { res.writeHead(404); res.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const profile = await mkdtemp(join(tmpdir(), 'atlas-dashboard-ui-'));
    t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
    const result = await headlessResult(browser, ['--disable-gpu', '--disable-background-networking',
      '--no-first-run', '--no-default-browser-check', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      '--user-data-dir=' + profile,
      `http://127.0.0.1:${server.address().port}/#${hash}`], finished);
    assert.equal(result, 'passed');
  });
}
