import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const browser = [process.env.ATHENA_TEST_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome','/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

test('headless hierarchy navigation, search, zoom, settings and refresh', {skip:browser ? false : 'Chromium executable unavailable'}, async t => {
  const root = new URL('../public/',import.meta.url);
  const nodes = [{id:'area',parent:null,type:'area',title:'Advocacy'}];
  for (let i=0;i<1200;i++) nodes.push({id:'p'+i,parent:'area',type:'project',title:'Project '+i,state:'active'});
  const data = {graph:{nodes,source:'Fixture'},instructions:{app:'App instructions',workflow:'Workflow instructions'},
    changes:[{at:'2026-12-09',summary:'Imported'}],connections:[{name:'Mnemo',status:'Connected'}],
    settingsUrl:'http://localhost:3000/settings',errors:[]};
  const exercise = async () => {
    const wait = check => new Promise((resolve,reject) => {
      if (check()) return resolve();
      const observer=new MutationObserver(() => {
        if (!check()) return;
        observer.disconnect();
        clearTimeout(timer);
        resolve();
      });
      const timer=setTimeout(() => {
        observer.disconnect();
        reject(Error('Timed out waiting for '+check+'; '+document.getElementById('status').textContent+' '+(window.pageError || '')));
      },30000);
      observer.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});
    });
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
      get('matches').querySelector('button').click();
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
    await fetch('/test-finished',{method:'POST',body:document.body.dataset.result});
  };
  let posts = 0;
  let finish;
  const assets = {
    '/dashboard.js':['text/javascript',new URL('dashboard.js',root)],
    '/dashboard.css':['text/css',new URL('dashboard.css',root)],
    '/icon.svg':['image/svg+xml',new URL('icon.svg',root)],
    '/packages/lib-ui/tokens.css':['text/css',new URL('../../../packages/lib-ui/tokens.css',root)],
  };
  const server = createServer(async (req,res)=>{
    if(req.url==='/') {
      const html = await readFile(new URL('index.html',root),'utf8');
      res.setHeader('content-type','text/html');
      res.end(html.replace('<head>', '<head><script>addEventListener("error",event=>window.pageError=event.message)</script>')
        .replace('</body>', () => '<script>addEventListener("load",'+exercise.toString()+')</script></body>'));
    } else if (req.url==='/test-finished' && req.method==='POST') {
      let result='';
      for await (const part of req) result+=part;
      res.end();
      finish(result);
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
  t.after(()=>{server.close();server.closeAllConnections();});
  const profile=await mkdtemp(path.join(tmpdir(),'athena-ui-'));
  t.after(()=>rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  for (const width of [1200,480]) {
    posts=0;
    const finished=new Promise(resolve=>{finish=resolve;});
    const child=spawn(browser,['--headless','--disable-gpu','--no-sandbox','--disable-extensions',
      '--disable-background-networking','--no-first-run','--disable-component-update','--user-data-dir='+profile,
      '--window-size='+width+',800','--remote-debugging-port=0','http://127.0.0.1:'+server.address().port],
      {timeout:180000,windowsHide:true,stdio:'ignore'});
    const exited=once(child,'exit');
    try {
      const result=await Promise.race([finished,exited.then(([code,signal])=>{
        throw Error(`Browser exited with ${signal || code} before reporting at width ${width}`);
      })]);
      assert.equal(result,'passed');
    } finally {
      if (child.exitCode===null && child.signalCode===null) {
        try {
          const [port,endpoint]=(await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).trim().split(/\r?\n/);
          const ws=new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
          await once(ws,'open',{signal:AbortSignal.timeout(10000)});
          ws.send(JSON.stringify({id:1,method:'Browser.close'}));
        } catch {child.kill();}
      }
      await exited;
    }
    assert.equal(posts,2);
  }
});
