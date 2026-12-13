import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { reviewGtd } from '../lib/gtd-review.mjs';
import { once } from 'node:events';
import { headlessResult } from '../../../scripts/headless-result.mjs';
import { existsSync } from 'node:fs';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Hosted runners provide stable Chrome in CHROME_BIN alongside a Chromium snapshot.
const browser = [process.env.ATHENA_TEST_BROWSER, process.env.CHROME_BIN,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome','/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

test('headless hierarchy navigation, search, zoom, settings and refresh', {skip:browser ? false : 'Chromium executable unavailable'}, async t => {
  const root = new URL('../public/',import.meta.url);
  const nodes = [{id:'area',parent:null,type:'area',title:'Advocacy'}];
  for (let i=0;i<1200;i++) nodes.push({id:'p'+i,parent:'area',type:'project',title:'Project '+i,state:'active'});
  nodes[1].state='paused';
  nodes.push({id:'complete',type:'action',title:'Finished',state:'done',parent:'p1'},
    {id:'meeting',type:'calendar',title:'Lunch'});
  nodes.push({id:'answer',type:'waiting-for',title:'Review draft',parent:null,state:'waiting',
      details:{person:'Editor',waitingOn:'See [[Project 1]]',chaseBy:'02-12-2026'}},
    {id:'renew',type:'waiting-for',title:'Renew',parent:'area',state:'waiting',details:{trigger:'after publication'}});
  const review = reviewGtd({nodes:nodes.filter(n=>n.type!=='calendar')},'2026-12-13');
  const data = {graph:{nodes,source:'Fixture',review},instructions:{app:'App instructions',workflow:'Workflow instructions'},
    changes:[{at:'2026-12-09',summary:'Imported'}],lastChange:{at:'2026-12-09',summary:'Updated Project 1'},
    connections:[{name:'Mnemo',status:'Connected'},{name:'Echo',status:'Check failed',lastSuccess:'2026-12-09'}],
    settingsUrl:'http://localhost:3000/settings',errors:[]};
  const exercise = async () => {
    const wait = async check => {
      for(let i=0;i<200;i++) {if(check()) return; await new Promise(resolve=>setTimeout(resolve,20));}
      throw Error('Timed out waiting for '+check);
    };
    const get = id=>document.getElementById(id);
    const check = (v,msg)=>{if(!v) throw Error(msg);};
    try {
      await wait(()=>get('source').textContent==='Fixture');
      check(!get('work').hidden && get('graph-panel').hidden,'tree by default');
      check(get('work').querySelectorAll('.work-project').length===1200,'project tree');
      check(get('work').querySelector('[data-key="project/p1"]').textContent.includes('Review draft'),'linked wait in project');
      check(get('work').querySelector('[data-key="waiting"]').textContent.includes('Renew'),'unlinked waits');
      get('views').querySelector('[data-mode="calendar"]').click();
      check(get('work').textContent.includes('Lunch') && !get('work').textContent.includes('Renew'),'calendar contains dates only');
      get('views').querySelector('[data-mode="graph"]').click();
      check(points.size===1203 && links.length===1201,'entire hierarchy');
      check(get('checks').textContent.includes('Last success') && get('sync').dataset.error==='true','failed with previous success');
      check(get('latest').textContent.includes('Updated Project 1'),'named last change');
      const scope = value => {get('scope').value=value; get('scope').dispatchEvent(new Event('change'));};
      get('counts').querySelectorAll('button')[1].click();
      check(index.size===1 && index.has('answer'),'only open person waits');
      scope('triggers');
      check(index.size===2 && index.has('renew') && index.has('area'),'event and parent');
      scope('past');
      check(index.size===1 && index.has('answer'),'follow-up date');
      get('review').open=true;
      const group=get('findings').querySelector('[data-group="linked"]');
      group.open=true;
      await wait(()=>group.querySelector('button'));
      const link=group.querySelector('button');
      check(link.textContent.includes('References Project 1'),'linked project hint');
      link.click();
      check(selected==='answer' && get('selection').textContent.includes('2026-12-02'),'inspect in full graph');
      scope('paused');
      check(index.size===2 && index.has('area') && index.has('p0'),'paused with parent');
      get('branch-items').querySelector('button').click();
      check(get('branch').textContent==='Advocacy' && get('branch-count').textContent==='1','browse paused branch');
      get('branch-items').querySelector('button').click();
      check(get('selection').textContent.includes('paused') && get('branch-items').querySelector('[aria-current=true]'),'selected paused project');
      get('trail').querySelector('button').click();
      scope('all');
      check(index.size===1205 && index.has('meeting') && index.has('complete'),'everything');
      scope('current');
      get('fit').click();
      const before=x;
      get('viewport').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}));
      check(x!==before,'pan');
      get('fit').click();
      const originalScale=scale;
      const rect=get('viewport').getBoundingClientRect();
      const wheel=new WheelEvent('wheel',{clientX:rect.left+100,clientY:rect.top+90,deltaY:-2});
      const cursor=wheel.clientX-rect.left, anchor=(cursor-x)/scale;
      get('viewport').dispatchEvent(wheel);
      check(scale>originalScale && scale<originalScale*1.02,'fine wheel zoom');
      check(Math.abs((cursor-x)/scale-anchor)<.001,'zoom stays under cursor');
      get('fit').click();
      check(x===before && scale===originalScale,'fit');
      get('search').value='1199';
      get('search').dispatchEvent(new Event('input'));
      get('matches').querySelector('button').click();
      check(points.get(selected).n.title==='Project 1199' && get('trail').textContent.includes('Advocacy'),'search lineage');
      check(points.size===1203,'selection retains whole graph');
      check(get('workflow').textContent==='Workflow instructions' && get('changes').textContent.includes('2026-12-09'),'reference');
      check(!get('settings').hidden && get('connections').textContent.includes('Connected'),'settings');
      get('refresh').click();
      check(get('refresh').disabled,'refresh busy');
      await wait(()=>get('status').textContent==='Refreshed.');
      get('refresh').click();
      await wait(()=>get('status').dataset.error==='true');
      check(!get('refresh').disabled && get('status').textContent.includes('503'),'retry');
      document.body.dataset.result='passed';
    } catch (e) {document.body.dataset.result=e.message;}
    await fetch('/result',{method:'POST',body:document.body.dataset.result});
  };
  let posts = 0;
  let report;
  let lastRequest;
  const assets = {
    '/work.js':['text/javascript',new URL('work.js',root)],
    '/dashboard.js':['text/javascript',new URL('dashboard.js',root)],
    '/dashboard.css':['text/css',new URL('dashboard.css',root)],
    '/icon.svg':['image/svg+xml',new URL('icon.svg',root)],
    '/packages/lib-ui/tokens.css':['text/css',new URL('../../../packages/lib-ui/tokens.css',root)],
  };
  const server = createServer(async (req,res)=>{
    lastRequest = req.method + ' ' + req.url;
    if(req.url==='/') {
      const html = await readFile(new URL('index.html',root),'utf8');
      res.setHeader('content-type','text/html');
      res.end(html.replace('</body>', '<script>addEventListener("DOMContentLoaded",'+exercise.toString()+')</script></body>'));
    } else if(req.url==='/result' && req.method==='POST') {
      let result='';
      for await(const part of req) result+=part;
      res.end();
      report(result);
    } else if (assets[req.url]) {
      const [type,file]=assets[req.url];
      res.setHeader('content-type',type); res.end(await readFile(file));
    } else if(req.url==='/api/dashboard' || req.url==='/api/dashboard/refresh') {
      if(req.url.endsWith('/refresh')) {
        let body='';
        for await(const part of req) body+=part;
        if(req.method!=='POST' || req.headers['content-type']!=='application/json' || body!=='{}') res.statusCode=400;
        if(++posts===2) res.statusCode=503;
      }
      res.setHeader('content-type','application/json'); res.end(JSON.stringify(data));
    } else {res.writeHead(404).end();}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(server[Symbol.asyncDispose].bind(server));
  for (const width of [1200,480]) {
    const profile=await mkdtemp(path.join(tmpdir(),'athena-ui-'));
    t.after(()=>rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
    posts=0;
    lastRequest='no fixture request';
    const result=new Promise(resolve=>{report=resolve;});
    const outcome=await headlessResult(browser,['--disable-gpu','--no-sandbox','--disable-extensions',
      '--disable-background-networking','--disable-background-timer-throttling','--disable-dev-shm-usage',
      '--no-first-run','--disable-component-update','--user-data-dir='+profile,
      '--window-size='+width+',800','http://127.0.0.1:'+server.address().port],result).catch(error=>{
        throw new Error(`${browser}, ${width}px, ${lastRequest}: ${error.message}`, {cause:error});
      });
    assert.equal(outcome,'passed');
    assert.equal(posts,2);
  }
});
