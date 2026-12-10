import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';

const browser = process.env.CHRONOS_TEST_BROWSER || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
const run = promisify(execFile);

// Exercise the shipped page in a local browser. Serve fixture responses for every API request.
async function exercise() {
  const by = id => document.getElementById(id);
  const check = (v, message) => { if (!v) throw Error(message); };
  const wait = async fn => {
    for (let n = 0; n < 100; n++) {
      if (fn()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error('Timed out waiting for the view');
  };
  try {
    await wait(() => by('board').querySelector('[data-entry="meet"]'));
    document.body.dataset.view = document.querySelector('[aria-pressed=true]').dataset.view;
    check(document.documentElement.scrollWidth <= innerWidth, 'page overflows viewport');
    check(document.querySelector('[aria-pressed=true]').dataset.view === (matchMedia('(max-width:760px)').matches ? 'day' : 'week'), 'viewport default');
    check(!by('board').querySelector('[data-entry="chase-a"]'), 'follow-ups hidden initially');
    by('chase').click();
    check(by('board').querySelector('.cell [data-entry="chase-a"]'), 'follow-up lane');
    check(by('board').querySelector('.track [data-entry="meet"]'), 'meeting on schedule');
    check(by('loose-list').textContent.includes('early spring'), 'loose date');
    by('athena').value = 'a'; by('athena').dispatchEvent(new Event('change'));
    check(!by('loose-list').textContent && by('board').querySelector('[data-entry="meet"]'), 'descendant filter');
    check(by('agora-field').hidden && !by('color').querySelector('[value=agora]'), 'disabled source options');
    const card = by('board').querySelector('[data-entry="meet"]');
    card.focus(); card.click();
    check(by('details').open && by('detail-data').textContent.includes('Parent › Child'), 'read-only details');
    by('close').click();
    check(document.activeElement === card, 'focus restored');
    by('next').click();
    check(!by('board').querySelector('[data-entry="meet"]'), 'next period');
    by('today').click();
    by('connections-link').click();
    await wait(() => !by('connections').hidden);
    check(by('sources').textContent.includes('Disconnected'), 'real connection state');
    const cards = [...by('sources').querySelectorAll('article')];
    check(cards.length === 5 && cards.some(el => el.textContent.includes('Waiting For archive unavailable')), 'source error');
    const google = cards.find(el => el.querySelector('h2').textContent === 'Google Calendar');
    check(google.querySelector('a').href === 'http://atlas.test:4700/#connections', 'configured Atlas destination');
    check(google.textContent.includes('2025'), 'per-source last success');
    by('refresh').click();
    await wait(() => !by('refresh').disabled);
    check(by('notice').textContent.includes('refreshed'), 'successful refresh');
    by('calendar-link').click();
    await wait(() => !by('calendar').hidden);
    check(by('board').textContent.includes('Updated meeting'), 'updated entries fetched');
    by('connections-link').click();
    await wait(() => !by('connections').hidden);
    by('refresh').click();
    await wait(() => !by('refresh').disabled);
    check(by('notice').textContent.includes('Fixture unavailable'), 'refresh failure visible');
    document.body.dataset.result = 'passed';
  } catch (e) { document.body.dataset.result = e.message; }
}

for (const width of [1150, 420]) test('read-only calendar in headless browser at width ' + width, { skip: !browser }, async t => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'chronos-view-'));
  t.after(() => fs.rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 }));
  let refreshes = 0;
  const calls = [];
  const server = http.createServer(async (req, res) => {
    if (req.url.startsWith('/api/')) {
      calls.push([req.method, req.url]);
      const today = new Date();
      today.setHours(10,0,0,0);
      const event = { id: 'meet', title: refreshes ? 'Updated meeting' : 'Meeting', kind: 'commitment', start: today.toISOString(),
        end: new Date(+today + 3600000).toISOString(), assignments: { athena: 'b' } };
      const base = { enabled: true, refreshedAt: '2025-01-02T12:00:00Z', error: null, manageUrl: 'http://atlas.test:4700/#apps' };
      const statusSources = { mnemo: base, waitingFor: { ...base, error: 'Waiting For archive unavailable' },
        google: { ...base, enabled: false, manageUrl: 'http://atlas.test:4700/#connections' },
        athena: base, agora: { ...base, enabled: false, refreshedAt: null } };
      const responses = {
        '/api/entries?chase=1': { entries: [event, { ...event, id: 'chase-a', kind: 'task' },
          { id: 'loose', title: 'Loose', when: 'early spring', kind: 'task' }] },
        '/api/status': { connected: false, canonical: true, pending: 0, conflicts: 0, sources: statusSources },
        '/api/lookups': { athena: { ...base, nodes: [{ id: 'a', title: 'Parent' },{ id: 'b', title: 'Child', parentId: 'a' }] }, agora: { ...statusSources.agora, nodes: [] } },
      };
      if (req.url === '/api/view/refresh') {
        refreshes++;
        res.writeHead(refreshes === 1 ? 200 : 503, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(refreshes === 1 ? { ok: true } : { error: 'Fixture unavailable' }));
      }
      res.writeHead(Object.hasOwn(responses, req.url) ? 200 : 404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(responses[req.url] || {}));
    }
    const filename = req.url === '/' ? 'index.html' : req.url.slice(1);
    if (!/^[\w.-]+$/.test(filename)) { res.writeHead(404); return res.end(); }
    try {
      let body = await fs.readFile(new URL('../public/' + filename, import.meta.url), 'utf8');
      if (filename === 'index.html') body = body.replace('</body>', '<script type="module">(' + exercise.toString() + ')()</script></body>');
      res.setHeader('Content-Type', { '.js':'text/javascript', '.css':'text/css', '.html':'text/html', '.svg':'image/svg+xml' }[path.extname(filename)] || 'application/json');
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { stdout } = await run(browser, ['--headless=new','--disable-gpu','--disable-extensions','--disable-background-networking',
    ...(process.platform === 'linux' && process.env.GITHUB_ACTIONS === 'true' ? ['--no-sandbox'] : []),
    '--no-first-run','--no-default-browser-check','--user-data-dir=' + profile, '--window-size=' + width + ',800',
    '--disable-component-update','--virtual-time-budget=7000','--dump-dom','http://127.0.0.1:' + server.address().port],
    { windowsHide: true, timeout: 120000 });
  assert.equal(stdout.match(/<body[^>]*data-result="([^"]+)"/)?.[1], 'passed');
  assert.equal(stdout.match(/<body[^>]*data-view="([^"]+)"/)?.[1], width > 760 ? 'week' : 'day');
  assert.equal(refreshes, 2);
  assert.deepEqual(calls.filter(([method]) => method !== 'GET'), Array(2).fill(['POST','/api/view/refresh']));
});
