import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { createServer } from '../server.mjs';

process.env.TALOS_LEGACY_EXECUTION = '1';

const browser = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/chromium',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p => p && existsSync(p));

async function withDashboard(profile, url, exercise) {
  const child = spawn(browser, ['--headless','--remote-debugging-pipe','--no-sandbox','--disable-gpu',
    '--user-data-dir=' + profile, 'about:blank'], {windowsHide:true, stdio:['ignore','ignore','pipe','pipe','pipe']});
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  const closed = once(child,'close');
  let serial = 0;
  let buffer = '';
  const pending = new Map();
  child.stdio[4].setEncoding('utf8');
  child.stdio[4].on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const message = JSON.parse(buffer.slice(0,end));
      buffer = buffer.slice(end+1);
      const waiter = pending.get(message.id);
      if (!waiter) continue;
      pending.delete(message.id);
      if (message.error) waiter.reject(Error(message.error.message));
      else waiter.resolve(message.result);
    }
  });
  const send = (method,params = {},sessionId) => new Promise((resolve,reject) => {
    const id = ++serial;
    pending.set(id,{resolve,reject});
    child.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0', error => { if (error) reject(error); });
  });
  child.stdio[3].on('error', () => {});
  let timer;
  async function check() {
    const {targetId} = await send('Target.createTarget',{url:'about:blank'});
    const {sessionId} = await send('Target.attachToTarget',{targetId,flatten:true});
    const call = (method,params) => send(method,params,sessionId);
    await call('Page.navigate',{url});
    await exercise(call);
  }
  try {
    await Promise.race([check(), closed.then(() => { throw Error('Browser exited: ' + stderr); }),
      new Promise((_,reject) => { timer = setTimeout(() => reject(Error('Dashboard timed out: '+stderr)),45000); })]);
  } finally {
    clearTimeout(timer);
    const kill = setTimeout(() => child.kill(),5000);
    if (child.exitCode === null) send('Browser.close').catch(() => {});
    try { await closed; } finally { clearTimeout(kill); }
  }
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
  const profile = await mkdtemp(path.join(tmpdir(),'talos-ui-'));
  const ui = createServer({ directory:profile,hestia: 'http://127.0.0.1:' + executor.address().port });
  // Hestia mounts the same static UI and library below /talos/.
  const embedded = width === 390;
  if (embedded) ui.prependListener('request', req => {
    if (req.url.startsWith('/talos/')) req.url = req.url === '/talos/' ? '/dashboard' : req.url.slice('/talos'.length);
  });
  ui.listen(0,'127.0.0.1'); await once(ui,'listening');
  t.after(() => ui.close());
  const url = 'http://127.0.0.1:' + ui.address().port;
  t.after(() => rm(profile,{recursive:true,force:true,maxRetries:5}));
  await withDashboard(profile, url + '/inspector', async call => {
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
      const executorNode = "[...document.querySelectorAll('.relationship-map button')].find(e=>e.textContent==='Hestia executor')";
      await wait('!!' + executorNode);
      const repositories = "[...document.querySelectorAll('summary')].find(e=>e.textContent==='Repositories')";
      await wait('!!' + repositories);
      await run(repositories + '.click()');
      await wait("[...document.querySelectorAll('summary')].some(e=>e.textContent==='owner/repo')");
      await run(executorNode + '.click()');
      await wait("document.querySelectorAll('article').length===9 && document.querySelector('article details')");
      assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"),true);
      await call('Network.enable');
      await call('Network.setBlockedURLs',{urls:['*/api/inspector/exchanges*']});
      await run("document.querySelector('article button').click()");
      await wait("document.querySelector('article').textContent.toLowerCase().includes('fetch')");
      await call('Network.setBlockedURLs',{urls:[]});
      const appUrl = url + (embedded ? '/talos/' : '/');
      await call('Page.navigate',{url:appUrl+'#b'});
      await wait("document.querySelector('#detail pre')?.textContent === " + JSON.stringify(plans[1].markdown));
      await call('Page.navigate',{url:appUrl});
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
      await wait("document.querySelector('.frame-status').textContent === 'Info updated'");
      assert.ok(reads > before);
      await call('Network.enable');
      await call('Network.setBlockedURLs', {urls:['*/api/talos/plans']});
      assert.equal(await run("const update=document.querySelector('#frame-refresh'); update.click(); update.ariaBusy"), 'true');
      await wait("!update.ariaBusy && document.querySelector('.frame-status').textContent.includes('fetch')");
      await call('Network.setBlockedURLs', {urls:[]});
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
  });
});
