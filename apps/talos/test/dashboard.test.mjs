import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { headlessResult } from '../../../scripts/headless-result.mjs';

const browser = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/chromium',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p => p && existsSync(p));
test('dashboard renders concurrent builders, dependency owner and the exact plan detail', { skip: !browser }, async t => {
  const basic = { repo:'owner/repo', source:'discussion', activity:[], workers:[], replaced:[], dependencies:[], waiting:[], reason:'' };
  const plans = [
    { ...basic, id:'a', title:'Shared A', step:'Running focused tests', next:'Builder', status:'building' },
    { ...basic, id:'b', title:'Shared B', step:'Waiting for another plan', next:'Predecessor builder', status:'queued',
      reason:'Shared A', markdown:'# Exact B\n\nAfter A.', dependencies:['a'], waiting:['a'], orderReason:'Approved predecessor a' },
    { ...basic, id:'c', title:'App C', step:'Implementing', next:'Builder', status:'building' },
  ];
  const assets = new URL('../public/', import.meta.url);
  const html = await readFile(new URL('index.html', assets),'utf8');
  let done;
  const result = new Promise(resolve => { done = resolve; });
  const exercise = async () => {
    try {
      for (let i=0; !document.querySelector('tbody') && i<100; i++) await new Promise(r=>setTimeout(r,50));
      const rows = [...document.querySelectorAll('tbody tr')].map(tr=>tr.innerText);
      document.querySelector('a[href="#b"]').click();
      await new Promise(r=>setTimeout(r,100));
      const detail = document.querySelector('main').innerText;
      const source = document.querySelector('a[href*="thread=discussion"]')?.getAttribute('href');
      await fetch('/result', { method:'POST', body:JSON.stringify({rows, detail, source}) });
    } catch (e) { await fetch('/result', {method:'POST',body:JSON.stringify({error:e.message})}); }
  };
  const server = http.createServer(async (req,res) => {
    if (req.url === '/') { res.setHeader('content-type','text/html'); return res.end(html.replace('</body>', '<script>(' + exercise + ')()</script></body>')); }
    if (req.url === '/app.js') { res.setHeader('content-type','text/javascript'); return res.end(await readFile(new URL('app.js',assets))); }
    if (req.url === '/api/talos/plans') return res.end(JSON.stringify({owner:true,plans}));
    if (req.url === '/result') {
      let text=''; for await (const part of req) text+=part;
      res.end(); return done(JSON.parse(text));
    }
    res.writeHead(404); res.end();
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>server.close());
  const profile = await mkdtemp(path.join(tmpdir(),'talos-ui-'));
  t.after(()=>rm(profile,{recursive:true,force:true,maxRetries:5}));
  const observed = await headlessResult(browser,['--no-sandbox','--disable-gpu','--user-data-dir='+profile,
    'http://127.0.0.1:'+server.address().port],result);
  assert.equal(observed.error,undefined);
  assert.equal(observed.rows.length,3);
  assert.match(observed.rows[0],/Shared A[\s\S]*Running focused tests[\s\S]*Builder/);
  assert.match(observed.rows[1],/Shared B[\s\S]*Waiting for another plan[\s\S]*Shared A[\s\S]*Predecessor builder/);
  assert.match(observed.rows[2],/App C[\s\S]*Implementing[\s\S]*Builder/);
  assert.ok(observed.detail.includes(plans[1].markdown));
  assert.match(observed.detail,/Shared A · unsatisfied/);
  assert.equal(observed.source,'/conversation?thread=discussion');
});
