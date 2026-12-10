import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const browser = [process.env.CHROME_BIN,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/google-chrome','/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

async function exercise() {
  const $ = id => document.getElementById(id);
  const original = window.fetch.bind(window);
  const writes = [];
  let checked = 0, revoked = false, finish;
  const item = {id:'item',subject:'Meeting',fromName:'Jane',date:100,state:'answered',sortedBy:'ai',reason:'Direct question',category:'reply'};
  const change = {type:'added',changedAt:100,item};
  window.fetch = async (url, opts = {}) => {
    if (opts.method === 'POST') writes.push(url);
    if (url === '/api/state') return Response.json({open:[{id:'secret',date:10,subject:'Code 013832',category:'code'}],
      log:[item],...(revoked && {processed:[]}),categories:{reply:{label:'Reply needed'}},connected:{google:!revoked},whatsapp:{status:'off'}});
    if (url === '/api/changelog') return Response.json({changes:[change],nextBefore:'a/b?c'});
    if (url === '/api/changelog?before=a%2Fb%3Fc') return Response.json({changes:[{type:'removed',id:'old',provider:'outlook',changedAt:5}],nextBefore:null});
    if (url === '/api/instructions') return Response.json({instructions:[{name:'Mail rules',text:'One\n  two'}]});
    if (url === '/api/outlook/status') return Response.json({configured:true,kind:'work',account:'Shared account',mailboxes:[{name:'me'}]});
    if (url === '/api/sync') {
      if (++checked === 1) { await new Promise(resolve=>{finish=resolve;}); return Response.json({ok:true}); }
      revoked = true; return Response.json({ok:false,errors:['Provider unavailable']});
    }
    throw Error('Unexpected request '+url);
  };
  const check = (v,msg) => {if (!v) throw Error(msg);};
  async function until(fn,msg) {
    for (let n=0;n<200;n++) { if(fn()) return; await new Promise(r=>setTimeout(r,15)); }
    throw Error(msg);
  }
  try {
    await until(()=>$('stream').querySelector('details'),'Messages missing');
    check($('stream').querySelector('strong').textContent==='Meeting','Wrong stream order');
    check(!$('stream').textContent.includes('013832'),'OTP exposed');
    $('stream').querySelector('summary').click();
    check($('stream').innerText.includes('Direct question'),'Missing classification reason');
    $('sync').click();
    await until(()=>finish,'Sync request missing');
    check($('sync').disabled && $('feedback').textContent.includes('Checking'),'Missing busy feedback');
    finish();
    await until(()=>!$('sync').disabled,'Check did not finish');
    check($('stream').querySelector('details').open && $('feedback').textContent.includes('complete'),'Lost detail or success feedback');
    location.hash='changelog';
    await until(()=>!$('changelog').hidden && !$('more').hidden,'Changelog missing');
    $('more').click();
    await until(()=>$('events').textContent.includes('removed'),'Older changes missing');
    location.hash='settings';
    await until(()=>$('instructions').querySelector('pre'),'Instructions missing');
    check($('instructions').querySelector('pre').textContent==='One\n  two','Lost formatting');
    check(!$('wa-link').hidden && document.querySelector('a[href="/settings/gmail"]'),'Missing connections');
    $('outlook-open').click();
    await until(()=>$('outlook-account').textContent.includes('Primary Inbox'),'Outlook missing');
    $('outlook-close').click();
    location.hash='messages';
    await until(()=>!$('messages').hidden,'Navigation failed');
    $('sync').click();
    await until(()=>!$('sync').disabled && $('feedback').textContent.includes('Provider unavailable'),'Partial failure missing');
    check(!$('stream').textContent.includes('Meeting'),'Revoked item retained');
    check(writes.join(',')==='/api/sync,/api/sync','Unexpected writes '+writes);
    document.body.dataset.result='passed';
  } catch(e) { document.body.dataset.result=e.message; }
  finally {await original('/finished');}
}

const headless = {skip:!browser && 'Chromium unavailable'};
test('inspect messages, published changes and connections, then check sources', headless, t=>runBrowser(t,exercise));

async function runBrowser(t, scenario, upstream) {
  const dir=new URL('../public/',import.meta.url);
  const index=(await readFile(new URL('index.html',dir),'utf8')).replace(/<link[^>]*https:\/\/[^>]*>/g,'');
  let release;
  const done=new Promise(r=>{release=r;});
  const server=createServer(async(req,res)=>{
    if(req.url==='/') {
      res.setHeader('content-type','text/html');
      res.end(index.replace('<script type="module"',()=>'<img hidden src="/pending"><script>('+scenario+')()</script><script type="module"'));
    } else if(upstream && req.url==='/api/state') {
      const state=await fetch(upstream+req.url,{headers:{'X-Hermes-UI':req.headers['x-hermes-ui'] || ''}});
      res.writeHead(state.status,{'content-type':'application/json'});
      res.end(await state.text());
    } else if(req.url==='/pending') {await done;res.end();}
    else if(req.url==='/finished') {release();res.end();}
    else if(['/app.css','/tokens.css','/app.js','/outlook.js','/icon.svg'].includes(req.url)) {
      res.setHeader('content-type',req.url.endsWith('.js')?'text/javascript':req.url.endsWith('.css')?'text/css':'image/svg+xml');
      res.end(await readFile(new URL(req.url.slice(1),dir)));
    } else {res.writeHead(404);res.end();}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{release();server.close();server.closeAllConnections();});
  const profile=await mkdtemp(join(tmpdir(),'hermes-dashboard-'));
  t.after(()=>rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  const {stdout}=await promisify(execFile)(browser,['--headless','--disable-gpu','--disable-background-networking','--no-first-run',
    '--no-default-browser-check',...(process.getuid?.()===0?['--no-sandbox']:[]),'--user-data-dir='+profile,'--dump-dom',
    'http://127.0.0.1:'+server.address().port],{timeout:30000,windowsHide:true});
  assert.equal(stdout.match(/<body[^>]*data-result="([^"]+)"/)?.[1],'passed');
}

test('real state renders all 203 historical records in published order',headless,async t=>{
  const dir=await mkdtemp(join(tmpdir(),'hermes-history-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const items={};
  for(let n=0;n<203;n++){
    const id='wa:'+n;
    items[id]={id,source:'whatsapp',category:'personal',state:'answered',date:n+1,subject:'History '+n};
  }
  await writeFile(join(dir,'items.json'),JSON.stringify({items}));
  Object.assign(process.env,{PORT:'0',HOST:'127.0.0.1',HERMES_DATA:dir,HERMES_BRAIN:dir,
    HERMES_NO_SYNC:'1',ATLAS_CONNECTIONS_DIR:dir,ATLAS_GMAIL_ACCESS_DIR:dir,ATLAS_URL:'http://127.0.0.1:1'});
  const {server}=await import('../server.mjs');
  if(!server.listening) await once(server,'listening');
  t.after(()=>server.close());
  const upstream='http://127.0.0.1:'+server.address().port;
  const state=await (await fetch(upstream+'/api/state',{headers:{'X-Hermes-UI':'1'}})).json();
  assert.equal(state.processed.length,203);
  assert.equal(state.log.length,200);
  await runBrowser(t,async function(){
    try {
      for(let n=0;n<200 && !document.querySelector('#stream details');n++) await new Promise(r=>setTimeout(r,15));
      const rows=[...document.querySelectorAll('#stream details')];
      if(rows.length!==203 || rows.some((row,n)=>row.dataset.key!=='wa:'+(202-n))) throw Error('Wrong history: '+rows.length);
      rows.at(-1).querySelector('summary').click();
      if(!rows.at(-1).innerText.includes('wa:0')) throw Error('Missing oldest record detail');
      document.body.dataset.result='passed';
    }catch(error){document.body.dataset.result=error.message;}
    finally{await fetch('/finished');}
  },upstream);
});
