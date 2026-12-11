import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { headlessResult } from '../../../scripts/headless-result.mjs';
import { createServer } from '../server.mjs';

const browser = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/chromium',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p => p && existsSync(p));

async function connect(profile, url) {
  for (let i = 0; i < 250; i++) {
    const port = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    if (port) {
      const tabs = await fetch('http://127.0.0.1:' + port.split('\n')[0] + '/json').then(r => r.json()).catch(() => []);
      const tab = tabs.find(t => t.url === url);
      if (tab) {
        const ws = new WebSocket(tab.webSocketDebuggerUrl);
        await once(ws, 'open');
        let id = 0;
        const call = (method, params) => new Promise((resolve, reject) => {
          const current = ++id;
          function reply(event) {
            const msg = JSON.parse(event.data);
            if (msg.id !== current) return;
            ws.removeEventListener('message', reply);
            if (msg.error) reject(Error(msg.error.message)); else resolve(msg.result);
          }
          ws.addEventListener('message', reply);
          ws.send(JSON.stringify({ id: current, method, params }));
        });
        return { call, close: () => ws.close() };
      }
    }
    await delay(50);
  }
  throw Error('Browser debugger did not open the dashboard');
}

for (const width of [1280, 390]) test('plan detail and settings restore context at ' + width + 'px', { skip: !browser }, async t => {
  const base = { repo:'owner/repo', source:'discussion', activity:[], workers:[], replaced:[], dependencies:[], waiting:[], reason:'' };
  const plans = [
    { ...base, id:'a', title:'Implement change', step:'Running focused tests', next:'Builder', status:'building' },
    { ...base, id:'b', title:'Dependent', step:'Waiting for another plan', next:'Predecessor builder', status:'queued',
      reason:'Implement change', markdown:'# Exact B\n\nAfter A.', dependencies:['a'], waiting:['a'], canDelete:true },
    { ...base, id:'c', title:'Held publication', step:'Waiting for merge approval', next:'Florian', status:'building', canMerge:true },
    { ...base, id:'d', title:'Draft', step:'Saved draft', next:'Florian', status:'draft', canDelete:true },
    { ...base, id:'e', title:'Completed', step:'Merged', next:'Complete', status:'merged' },
  ];
  let reads = 0;
  const policy = { default:'auto', overrides:{} };
  const executor = http.createServer(async (req,res) => {
    if (req.url === '/api/talos/policy' && req.method === 'POST') {
      let payload = '';
      for await (const chunk of req) payload += chunk;
      const { repo, mode } = JSON.parse(payload);
      if (repo) policy.overrides[repo] = mode; else policy.default = mode;
      return res.end(JSON.stringify(policy));
    }
    reads++;
    res.end(JSON.stringify({owner:true,plans,policy}));
  });
  executor.listen(0,'127.0.0.1'); await once(executor,'listening');
  t.after(() => executor.close());
  const ui = createServer({ hestia: 'http://127.0.0.1:' + executor.address().port });
  // Hestia mounts the same static UI and library below /talos/.
  const embedded = width === 390;
  if (embedded) ui.prependListener('request', req => {
    if (req.url.startsWith('/talos/')) req.url = req.url.slice('/talos'.length);
  });
  ui.listen(0,'127.0.0.1'); await once(ui,'listening');
  t.after(() => ui.close());
  const url = 'http://127.0.0.1:' + ui.address().port + (embedded ? '/talos/' : '/');
  const profile = await mkdtemp(path.join(tmpdir(),'talos-ui-'));
  t.after(() => rm(profile,{recursive:true,force:true,maxRetries:5}));
  async function exercise() {
    const { call, close } = await connect(profile, url);
    try {
      await call('Emulation.setDeviceMetricsOverride', { width, height:800, mobile:width < 400, deviceScaleFactor:1 });
      await call('Emulation.setEmulatedMedia', { features:[{name:'prefers-reduced-motion',value:'reduce'}] });
      const run = async expression => {
        const { result, exceptionDetails } = await call('Runtime.evaluate', {expression, returnByValue:true});
        if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
        return result.value;
      };
      const wait = async expression => {
        for (let i=0; i<100; i++) { if (await run(expression)) return; await delay(30); }
        assert.fail(expression);
      };
      await wait("!!document.querySelector('article a')");
      assert.deepEqual(await run("[...document.querySelectorAll('article .symbol')].map(e=>e.ariaLabel)"), ['working','waiting','waiting','idle']);
      assert.equal(await run("getComputedStyle(document.querySelector('.working')).animationName"), 'none');
      await run("document.querySelector('[data-id=b]').focus()");
      for (const type of ['rawKeyDown','keyUp']) await call('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
      await wait("document.activeElement.matches('#detail .back')");
      assert.equal(await run("document.querySelector('#detail pre').textContent"), plans[1].markdown);
      assert.equal(await run("document.querySelector('#detail a:nth-of-type(2)').getAttribute('href')"), embedded ? '/?thread=discussion' : '/conversation?thread=discussion');
      assert.equal(await run("!!document.querySelector('#view').offsetWidth"), width > 700);
      assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true);
      const before = reads;
      await run("document.querySelector('#frame-refresh').click()");
      await wait("document.querySelector('.frame-status').textContent === 'Refreshed'");
      assert.ok(reads > before);
      assert.equal(await run("location.hash"), '#b');
      if (process.env.TALOS_CAPTURE_PILOT === '1') {
        const dir = new URL('../docs/pilot/', import.meta.url);
        await mkdir(dir,{recursive:true});
        const shot = await call('Page.captureScreenshot',{format:'png'});
        await writeFile(new URL('talos-'+width+'.png',dir),Buffer.from(shot.data,'base64'));
      }
      await run("document.querySelector('#frame-settings').click()");
      await wait("document.activeElement.matches('#settings .back')");
      await run("const select=document.querySelector('#policies select'); select.value='manual'; select.dispatchEvent(new Event('change'))");
      for (let i=0; i<50 && !await run("document.querySelector('#policies').innerText.includes('Inherit (Manual)')"); i++) await delay(20);
      assert.equal(policy.default, 'manual');
      await run("document.querySelector('#settings .back').click()");
      await wait("location.hash === '#b' && document.activeElement.id === 'frame-settings'");
      await run("document.querySelector('#detail .back').click()");
      await wait("document.activeElement.dataset.id === 'b'");
      if (width <= 700) await run("document.querySelector('#frame-logo').click()");
      await run("document.querySelector('nav a[href$=history]').click()");
      await wait("!!document.querySelector('.completed')");
    } finally { close(); }
  }
  await headlessResult(browser,['--remote-debugging-port=0','--no-sandbox','--disable-gpu','--user-data-dir='+profile,url],exercise());
});
