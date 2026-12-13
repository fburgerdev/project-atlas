import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';

const browser = process.env.CHRONOS_TEST_BROWSER || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);


async function inspectPage(args, profile, url, width, file) {
  const child = spawn(browser, [...args, '--remote-debugging-port=0', 'about:blank'], {windowsHide:true, stdio:'ignore'});
  const exited=once(child,'exit');
  let socket;
  // A browser process waiting on a stalled profile or DevTools command
  // must not outlive the test or leave the suite hanging.
  const deadline=setTimeout(()=>child.kill('SIGKILL'),50000);
  try {
    let port;
    for (let i = 0; i < 560 && !port; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      port = await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').then(s => s.split('\n')[0].trim()).catch(() => '');
    }
    assert.ok(port,'Browser startup did not publish its debugging port');
    let page;
    for (let i = 0; i < 100 && !page; i++) {
      const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      page = pages.find(p => p.type==='page' && p.url==='about:blank');
      if (!page) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(page, 'fixture tab opened');
    socket = new WebSocket(page.webSocketDebuggerUrl);
    const closed=new Promise((_,reject)=>{
      socket.onclose=()=>reject(Error('Fixture browser disconnected'));
      socket.onerror=()=>reject(Error('Fixture browser connection failed'));
    });
    await Promise.race([closed,new Promise(resolve=>{socket.onopen=resolve;})]);
    let id = 0;
    function command(method, params = {}) {
      return Promise.race([closed,new Promise((resolve,reject) => {
        const request = ++id;
        socket.onmessage = ({data}) => {
          const msg = JSON.parse(data);
          if (msg.id === request) msg.error ? reject(Error(msg.error.message)) : resolve(msg.result);
        };
        socket.send(JSON.stringify({id:request, method, params}));
      })]);
    }
    await command('Emulation.setDeviceMetricsOverride', {width, height:800, deviceScaleFactor:1, mobile:false});
    await command('Page.navigate',{url});
    const expression=file ? 'Boolean(document.querySelector("[data-entry=meet]"))' : 'document.body?.dataset.result';
    let ready;
    for (let i = 0; i < 300 && !ready; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      ready = (await command('Runtime.evaluate', {expression})).result.value;
    }
    if (!ready) throw Error((await command('Runtime.evaluate', {expression:'location.href + " " + document.body.innerText.slice(0,200)'})).result.value);
    if (file) {
      const {data} = await command('Page.captureScreenshot');
      await fs.writeFile(file, Buffer.from(data, 'base64'));
    } else {
      assert.equal(ready,'passed');
      const view=await command('Runtime.evaluate',{expression:'document.body.dataset.view'});
      assert.equal(view.result.value,width > 700 ? 'week' : 'day');
    }
    socket.send(JSON.stringify({id:++id, method:'Browser.close'}));
    await exited;
  } finally { clearTimeout(deadline); socket?.close(); child.kill(); }
}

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
    document.body.dataset.view = document.querySelector('#frame-nav [aria-current=page]').hash.slice(1);
    check(document.documentElement.scrollWidth <= innerWidth, 'page overflows viewport');
    const phone = matchMedia('(max-width:700px)').matches;
    if (!phone) check(by('board').getBoundingClientRect().left >= by('frame-nav').getBoundingClientRect().right,
      'pinned navigation does not obscure the time axis');
    check(document.querySelector('#frame-nav [aria-current=page]').hash.slice(1) === (phone ? 'day' : 'week'), 'viewport default');
    for (const view of ['day','week',phone ? 'day' : 'week']) {
      if (phone) by('frame-logo').click();
      by(view + '-link').click();
      await wait(() => by(view + '-link').getAttribute('aria-current') === 'page' && location.hash === '#' + view);
      check(by('board').querySelectorAll('.day-head').length === (view === 'day' ? 1 : 7), 'view switch');
    }
    check(!by('board').querySelector('[data-entry="chase-a"]'), 'follow-ups hidden initially');
    by('chase').click();
    check(by('board').querySelector('.cell [data-entry="chase-a"]'), 'follow-up lane');
    check(by('board').querySelector('.track [data-entry="meet"]'), 'meeting on schedule');
    check(by('legend').textContent.includes('Confirmed · 1'), 'visible commitments');
    by('agenda-view').click();
    check(by('board').classList.contains('agenda') && by('board').querySelector('[data-entry="chase-a"]'),'agenda respects follow-ups');
    check(by('agenda-view').getAttribute('aria-pressed')==='true','agenda layout active');
    by('grid-view').click();
    check(by('loose-list').textContent.includes('early spring'), 'loose date');
    by('athena').value = 'a'; by('athena').dispatchEvent(new Event('change'));
    check(!by('loose-list').textContent && by('board').querySelector('[data-entry="meet"]'), 'descendant filter');
    check(by('agora-field').hidden && !by('color').querySelector('[value=agora]'), 'disabled source options');
    const card = by('board').querySelector('[data-entry="meet"]');
    card.focus(); card.click();
    check(phone ? getComputedStyle(by('calendar')).display === 'none' :
      by('details').getBoundingClientRect().left >= by('board').getBoundingClientRect().right, 'responsive entry detail');
    check(by('details').open && by('detail-data').textContent.includes('Parent › Child'), 'read-only details');
    by('close').click();
    check(document.activeElement === card, 'focus restored');
    by('next').click();
    check(!by('board').querySelector('[data-entry="meet"]'), 'next period');
    by('today').click();
    by('frame-settings').click();
    await wait(() => !by('connections').hidden);
    check(by('sources').textContent.includes('Disconnected'), 'real connection state');
    const cards = [...by('sources').querySelectorAll('article')];
    check(cards.length === 5 && cards.some(el => el.textContent.includes('Waiting For archive unavailable')), 'source error');
    const google = cards.find(el => el.querySelector('h2').textContent === 'Google Calendar');
    check(google.querySelector('a').href === 'http://atlas.test:4700/#connections', 'configured Atlas destination');
    check(google.textContent.includes('2025'), 'per-source last success');
    by('refresh').click();
    check(by('frame-refresh').getAttribute('aria-busy') === 'true', 'update busy');
    await wait(() => !by('refresh').disabled);
    check(by('notice').textContent.includes('updated'), 'successful refresh');
    location.hash = 'calendar';
    await wait(() => !by('calendar').hidden);
    check(by('board').textContent.includes('Updated meeting'), 'updated entries fetched');
    check(by('athena').value === 'a', 'legacy calendar destination preserves filters');
    by('frame-settings').click();
    await wait(() => !by('connections').hidden);
    by('refresh').click();
    await wait(() => !by('refresh').disabled);
    check(by('notice').textContent.includes('Fixture unavailable'), 'refresh failure visible');
    await wait(() => document.querySelector('.frame-status').textContent.includes('Fixture unavailable'));
    document.body.dataset.result = 'passed';
  } catch (e) { document.body.dataset.result = e.message; }
}

for (const width of [1150, 420]) test('read-only calendar in headless browser at width ' + width, { skip: !browser, timeout:60000 }, async t => {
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
    const filename = req.url === '/' || req.url === '/?preview' ? 'index.html' : req.url.slice(1);
    if (!/^[\w.-]+$/.test(filename)) { res.writeHead(404); return res.end(); }
    try {
      const assets = ['frame.css', 'frame.js'].includes(filename) ? '../../../packages/lib-ui/' : '../public/';
      let body = await fs.readFile(new URL(assets + filename, import.meta.url), 'utf8');
      if (filename === 'index.html' && !req.url.includes('preview')) body = body.replace('</body>', '<script type="module">(' + exercise.toString() + ')()</script></body>');
      res.setHeader('Content-Type', { '.js':'text/javascript', '.css':'text/css', '.html':'text/html', '.svg':'image/svg+xml' }[path.extname(filename)] || 'application/json');
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const args = ['--headless=new','--disable-gpu','--disable-extensions','--disable-background-networking',
    ...(process.platform === 'linux' && process.env.GITHUB_ACTIONS === 'true' ? ['--no-sandbox'] : []),
    '--no-first-run','--no-default-browser-check','--user-data-dir=' + profile, '--window-size=' + width + ',800',
    '--disable-component-update'];
  const url = 'http://127.0.0.1:' + server.address().port;
  if (process.env.CHRONOS_PILOT_SCREENSHOTS) {
    const dir = path.resolve(process.env.CHRONOS_PILOT_SCREENSHOTS);
    await fs.mkdir(dir, {recursive:true});
    await inspectPage(args, profile, url + '/?preview', width, path.join(dir, width > 700 ? 'desktop.png' : 'phone.png'));
  }
  // Wait on the page's actual assertion result. A virtual clock can stall
  // indefinitely while Chromium is waiting for local HTTP responses.
  await inspectPage(args,profile,url,width);
  assert.equal(refreshes, 2);
  assert.deepEqual(calls.filter(([method]) => method !== 'GET'), Array(2).fill(['POST','/api/view/refresh']));
});
