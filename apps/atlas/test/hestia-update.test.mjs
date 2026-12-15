import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {createRunner} from '../runner.mjs';

const git = (cwd,...args) => execFileSync('git',['-c','user.name=Test','-c','user.email=t@example.org',...args],{cwd,encoding:'utf8'}).trim();
const freePort = () => new Promise(resolve => {
  const s = net.createServer();
  s.listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>resolve(port));});
});

// Real IPC, gate, self-update and shutdown code. A controllable busy flag stands
// in for a live conversation. No model, production data or network repo involved.
const worker = `
import http from 'node:http';
const moduleAt = file => import(new URL(file, process.env.TEST_SERVER));
const updates = await moduleAt('selfupdate.js');
const {atlasControl} = await moduleAt('atlas-control.js');
let busy = true;
let middleware;
const app = {post(){},use(fn){middleware=fn;}};
const server = http.createServer((req,res)=>middleware(req,res,async()=>{
  const url = new URL(req.url,'http://localhost');
  const route = url.pathname;
  if (route==='/idle') busy=false;
  if (route==='/lock') updates.lockForUpdate();
  if (route==='/unlock') updates.unlockUpdate();
  const result = route==='/check' ? await updates.checkNow({force:url.searchParams.has('target'),target:url.searchParams.get('target')}) : {};
  res.end(JSON.stringify({pid:process.pid, ...updates.updateStatus(),outcome:result.outcome}));
}));
const ready = atlasControl({app, busy:()=>busy, server:()=>server, forcedDeployment:updates.forcedDeployment});
updates.startSelfUpdate({selfUpdate:false},{busy:()=>busy});
server.listen(Number(process.env.PORT),'127.0.0.1',ready);
`;

test('a busy Hestia keeps serving through offers, lock and unlock, and controls both kinds of restart',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-update-'));
  const work=path.join(root,'origin'),repo=path.join(root,'clone'),data=path.join(root,'data');
  const port=await freePort();
  git(root,'init','-q','-b','main',work);
  const write=(file,body)=>{
    const dest=path.join(work,'apps',file);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.writeFileSync(dest,body);
  };
  const publish=(app,subject)=>{
    write(app+'/version',subject);
    git(work,'add','.');
    git(work,'commit','-qm',subject);
    return git(work,'rev-parse','HEAD');
  };
  write('hestia/atlas.json',fs.readFileSync(new URL('../../hestia/atlas.json',import.meta.url)));
  write('hestia/package.json','{"type":"module"}');
  write('hestia/server/index.js',worker);
  const first=publish('hestia','first');
  git(root,'clone','-q',work,repo);
  fs.mkdirSync(data);
  let shutdown;
  const runner=createRunner({repo,names:['hestia'],ports:{hestia:port},dataFor:()=>data,
    runtimeEnv:()=>({TEST_SERVER:new URL('../../hestia/server/',import.meta.url).href}),
    stateFile:path.join(root,'timers.json'),logDir:path.join(root,'logs'),
    onSelfChanged:permit=>{shutdown=runner.stopAll(permit);}});
  const get=async(route='/')=>{
    const response=await fetch('http://127.0.0.1:'+port+route,{signal:AbortSignal.timeout(10000)});
    assert.equal(response.status,200);
    return response.json();
  };
  t.after(async()=>{
    await get('/idle').catch(()=>{});
    await runner.stopAll();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  });
  const serving=async previous=>{
    for(let i=0;i<120;i++){
      const state=await get().catch(()=>null);
      if(state && state.pid!==previous)return state;
      await delay(100);
    }
    assert.fail(fs.readFileSync(path.join(root,'logs/hestia.log'),'utf8'));
  };
  await runner.init();
  const live=await serving();
  assert.equal(live.mode,'atlas');
  assert.equal((await get('/check')).outcome,'current');
  const second=publish('hestia','second');
  assert.equal(await runner.deploy(),'waiting');
  assert.equal(git(repo,'rev-parse','HEAD'),first);
  const offered=await get();
  assert.equal(offered.target,second);
  assert.equal(offered.lock.locked,false);
  assert.equal((await get('/lock')).lock.reason,'update');
  assert.equal((await get('/unlock')).lock.locked,false);
  const third=publish('hestia','third');
  assert.equal((await get('/check?target='+second)).outcome,'waiting');
  assert.equal((await get()).target,third);
  assert.equal((await get('/lock')).pid,live.pid);
  await get('/idle');
  const restarted=await serving(live.pid);
  assert.equal(restarted.available,'');
  assert.equal(git(repo,'rev-parse','HEAD'),third);

  publish('other','unrelated');
  assert.equal(await runner.deploy(),'deployed');
  assert.equal((await get()).available,'');
  const atlas=publish('atlas','new Atlas');
  assert.equal(await runner.deploy(),'waiting');
  assert.equal(shutdown,undefined);
  assert.equal((await get()).pid,restarted.pid);
  assert.equal((await get('/check?target='+atlas)).outcome,'updating');
  for(let i=0;i<60 && !shutdown;i++)await delay(100);
  assert.ok(shutdown);
  await shutdown;
  assert.equal(git(repo,'rev-parse','HEAD'),atlas);
});
