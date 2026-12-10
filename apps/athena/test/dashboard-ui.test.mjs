import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { headlessResult } from '../../../scripts/headless-result.mjs';
import { existsSync } from 'node:fs';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const browser = [process.env.ATHENA_TEST_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium','/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

test('the dashboard identifies Athena in the tab and navigation and uses its approved icon', async () => {
  const root = new URL('../public/', import.meta.url);
  const html = await readFile(new URL('index.html', root), 'utf8');
  const { name } = JSON.parse(await readFile(new URL('../atlas.json', root), 'utf8'));
  assert.ok(html.includes(`<title>${name}</title>`));
  const rail = html.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)?.[1];
  const image = rail?.match(/<img\b[^>]*>/)?.[0];
  assert.ok(image?.includes('src="icon.svg"') && image.includes(`alt="${name}"`));
  assert.deepEqual(await readFile(new URL('icon.svg', root)),
    await readFile(new URL('../../../packages/lib-ui/icons/athena.svg', root)));
});

test('headless hierarchy navigation, search, zoom, settings and refresh', {skip:browser ? false : 'Chromium executable unavailable'}, async t => {
  const root = new URL('../public/',import.meta.url);
  const nodes = [{id:'area',parent:null,type:'area',title:'Advocacy'}];
  for (let i=0;i<1200;i++) nodes.push({id:'p'+i,parent:'area',type:['horizon-50000','next-action','waiting-for','calendar','someday'][i] || 'project',title:'Project '+i,state:'active'});
  const data = {graph:{nodes,source:'Fixture'},instructions:{app:'App instructions',workflow:'Workflow instructions'},
    changes:[{at:'2026-12-09',summary:'Imported'}],connections:[{name:'Mnemo',status:'Connected'}],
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
      check(points.size===1201 && links.length===1200,'entire hierarchy');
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
      check(get('matches').querySelector('button').textContent.includes('Project 1199 · Project'),'typed result');
      get('matches').querySelector('button').click();
      check(get('trail').textContent.includes('Project 1199 · Project'),'typed selection');
      check(['Area','Project','Horizon','Next action','Waiting for','Calendar','Someday'].every(label=>get('legend').textContent.includes(label)),'live types');
      const camera=[x,y,scale,selected].join();
      for(const id of ['instructions','changelog','preferences','workspace']) {
        document.querySelector('[data-view="'+id+'"]').click();
        check(document.querySelectorAll('.page:not([hidden])').length===1 && !get(id).hidden,'single view '+id);
      }
      check(camera===[x,y,scale,selected].join(),'camera and selection restored');
      check(document.documentElement.scrollHeight===innerHeight && document.documentElement.scrollWidth===innerWidth,'viewport fit');
      check(get('viewport').clientHeight>innerHeight*.55 && get('graph').width===Math.round(get('viewport').clientWidth*Math.min(devicePixelRatio,2)),'canvas size');
      check(points.get(selected).n.title==='Project 1199' && get('trail').textContent.includes('Advocacy'),'search lineage');
      check(points.size===1201,'selection retains whole graph');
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
  // Give each size a fresh dashboard in the same browser session.
  const runWidths = async () => {
    try {
      for (const width of [1200,480]) {
        const frame=document.createElement('iframe');
        frame.width=width;
        frame.height=800;
        frame.src='/dashboard';
        const loaded=new Promise(resolve=>frame.onload=resolve);
        document.body.append(frame);
        await loaded;
        if (frame.contentWindow.innerWidth!==width) throw Error('Wrong viewport at '+width);
        await frame.contentWindow.exercise();
        const result=frame.contentDocument.body.dataset.result;
        if (result!=='passed') throw Error(width+'px: '+result);
        frame.remove();
      }
      document.body.dataset.result='passed';
    } catch (e) {document.body.dataset.result=e.message;}
    finally { await fetch('/finished'); }
  };
  let posts = 0;
  let report;
  const assets = {
    '/dashboard.js':['text/javascript',new URL('dashboard.js',root)],
    '/dashboard.css':['text/css',new URL('dashboard.css',root)],
    '/icon.svg':['image/svg+xml',new URL('icon.svg',root)],
    '/packages/lib-ui/tokens.css':['text/css',new URL('../../../packages/lib-ui/tokens.css',root)],
  };
  const server = createServer(async (req,res)=>{
    if(req.url==='/') {
      res.setHeader('content-type','text/html');
      res.end('<!doctype html><body><img hidden src="/pending"><script>('+runWidths+')()</script></body>');
    } else if(req.url==='/dashboard') {
      const html = await readFile(new URL('index.html',root),'utf8');
      res.setHeader('content-type','text/html');
      res.end(html.replace('</body>', '<script>addEventListener("load",'+exercise.toString()+')</script></body>'));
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
        if(++posts%2===0) res.statusCode=503;
      }
      res.setHeader('content-type','application/json'); res.end(JSON.stringify(data));
    } else {res.writeHead(404).end();}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{releaseLoad?.();server.close();server.closeAllConnections();});
  const profile=await mkdtemp(path.join(tmpdir(),'athena-ui-'));
  t.after(()=>rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  for (const width of [1200,480]) {
    posts=0;
    const result=new Promise(resolve=>{report=resolve;});
    const outcome=await headlessResult(browser,['--disable-gpu','--no-sandbox','--disable-extensions',
      '--disable-background-networking','--no-first-run','--disable-component-update','--user-data-dir='+profile,
      '--window-size='+width+',800','http://127.0.0.1:'+server.address().port],result);
    assert.equal(outcome,'passed');
    assert.equal(posts,2);
  }
});
