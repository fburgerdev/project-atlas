import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { directorServiceFixture } from './fixtures/director-service.mjs';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import net from 'node:net';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as hestiaLeases from '../../hestia/server/atlaslease.js';

// The shipped catalogue contains live device URLs. Keep this dashboard fixture on loopback.
async function isolatedRegistry() {
  const {apps} = JSON.parse(await fs.readFile(new URL('../seed/registry.json',import.meta.url)));
  return {apps:apps.map(app => ({...app,installs:[]})),connections:[],places:[]};
}

test('standby routes leases, blocks unsafe moves and can initiate and retry exact-checkpoint handover', {timeout:120000}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'director-http-'));
  const remote = path.join(root,'origin.git');
  const git = (...args) => execFileSync('git',args,{cwd:root,windowsHide:true,stdio:'pipe'}).toString().trim();
  git('init','--bare','-b','main',remote);
  git('init','-b','main','seed');
  git('-C','seed','-c','user.name=Atlas','-c','user.email=a@example.test','commit','--allow-empty','-m','seed');
  git('-C','seed','push',remote,'HEAD:main');
  const urls = {}, children = [], serviceFixtures = {}, token = randomUUID();
  t.after(async () => {
    await Promise.all(children.map(async child => { if (child.exitCode !== null || child.signalCode) return; const done = once(child,'exit'); child.kill(); await done; }));
    await fs.rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  for (const id of ['a','b']) {
    const listener = net.createServer().listen(0,'127.0.0.1');
    await once(listener,'listening');
    urls[id] = 'http://127.0.0.1:' + listener.address().port;
    await new Promise(resolve => listener.close(resolve));
  }
  const service = http.createServer((req,res) => res.end('device a ' + req.url)).listen(0,'127.0.0.1');
  await once(service,'listening');
  t.after(() => service.close());
  const address = 'http://127.0.0.1:' + service.address().port;
  for (const id of ['a','b']) {
    const peer = id === 'a' ? 'b' : 'a', dir = path.join(root,id);
    await fs.mkdir(dir);
    serviceFixtures[id] = await directorServiceFixture(dir);
    if (id === 'a') {
      const reg = await isolatedRegistry();
      reg.apps.push({id:'sample',name:'Sample',path:'apps/sample',installs:[{device:'a',url:address,local:true}]});
      await fs.writeFile(path.join(dir,'registry.json'),JSON.stringify(reg));
    }
    await fs.writeFile(path.join(dir,'config.json'),JSON.stringify({dataHome:remote,handoverDevice:id,
      director:{device:id,initialDirector:'a',peers:[peer]},handoverPeers:{[peer]:{url:urls[peer],tokenEnv:'ATLAS_HANDOVER_TEST',services:{sample:address}}}}));
    const child = fork(new URL('../server.mjs',import.meta.url),[],{windowsHide:true,silent:true,execArgv:[],
      env:{...process.env,...serviceFixtures[id].env,HOME:dir,LOCALAPPDATA:dir,APP_AI_DATA:path.join(dir,'hestia'),ATLAS_DATA:dir,ATLAS_PORT:new URL(urls[id]).port,ATLAS_HANDOVER_TEST:token,ATLAS_PROJECT_REPO:'',ATLAS_RUN:'',ATLAS_LIB_UI_DIR:''}});
    children.push(child); child.stdout.resume(); child.stderr.resume();
    await Promise.race([once(child,'message'),once(child,'exit').then(() => { throw new Error('Atlas startup failed'); })]);
  }
  const call = (id,url,method,body) => fetch(urls[id]+url,{method,headers:{'Content-Type':'application/json',Origin:urls[id]},body:body && JSON.stringify(body)});
  const stable = urls.b + '/api/apps/sample/';
  const dashboard = await (await call('b','/api/state','GET')).json();
  assert.equal(dashboard.live?.handovers?.owners?.sample,'a',JSON.stringify(dashboard.error));
  assert.equal((await (await call('b','/api/discovery','GET')).json()).apps.sample,stable);
  assert.equal(await (await fetch(stable+'before')).text(),'device a /before');
  await serviceFixtures.b.disable();
  const noService = await call('a','/api/director/move','POST',{target:'b'});
  assert.match((await noService.json()).error,/service|launcher/);
  await serviceFixtures.b.enable();
  const targetGit = path.join(root,'b','data-project-atlas');
  git('-C',targetGit,'remote','set-url','--push','origin',path.join(root,'not-a-repository'));
  const noWrite = await call('a','/api/director/retry','POST',{});
  assert.match((await noWrite.json()).error,/write credentials/);
  assert.equal((await (await call('a','/api/director','GET')).json()).active,true);
  git('-C',targetGit,'remote','set-url','--push','origin',remote);
  const lease = await (await call('b','/api/leases','POST',{repo:'test/repo',holder:{app:'test',id:'1'}})).json();
  assert.ok(lease.granted,JSON.stringify(lease));
  const move = await call('b','/api/director/retry','POST',{});
  assert.match((await move.json()).error,/leases/);
  assert.equal((await call('b','/api/leases/'+lease.id,'DELETE')).status,200);
  const hestiaWork = path.join(root,'a','data-project-atlas','apps','hestia','worktrees','test','project','thread');
  await fs.mkdir(hestiaWork,{recursive:true});
  const busy = await call('b','/api/director/retry','POST',{});
  assert.match((await busy.json()).error,/worktrees/);
  await fs.rmdir(hestiaWork);
  const retry = await call('b','/api/director/retry','POST',{});
  const result = await retry.json();
  assert.equal(result.active,true,JSON.stringify(result));
  assert.equal(git('-C',path.join(root,'b','data-project-atlas'),'rev-parse','HEAD'),git('--git-dir',remote,'rev-parse','main'));
  assert.equal((await (await call('a','/api/director','GET')).json()).active,false);
  for (const id of ['a','b']) {
    const journal = JSON.parse(await fs.readFile(path.join(root,id,'director.json'),'utf8'));
    assert.equal((await (await call(id,'/api/director','GET')).json()).paired,true);
    assert.equal(journal.active,id === 'b');
    assert.equal(journal.owner,'b');
    assert.equal(journal.epoch,1);
    assert.equal(await fs.readFile(path.join(root,id,'director-paired'),'utf8'),'');
  }
  assert.equal(await (await fetch(stable+'after')).text(),'device a /after');
  const hestiaAsk = async id => {
    hestiaLeases.start({}, {enabled:true, url:urls[id], atlasConfigFile:path.join(root,id,'config.json')});
    try {
      assert.equal(hestiaLeases.requiresAuthority(),true);
      return await hestiaLeases.ask({repo:'test/hestia',holder:{id:'thread'}});
    } finally { hestiaLeases.stop(); }
  };
  assert.deepEqual(await hestiaAsk('a'),{down:true});
  const newGrant = await hestiaAsk('b');
  assert.equal(newGrant.granted,true);
  await call('b','/api/leases/'+newGrant.id,'DELETE');
  const rejected = await call('b','/api/director/peer/activate','POST',{});
  assert.equal(rejected.status,403);
  const exited = once(children[1],'exit');
  children[1].kill();
  await exited;
  assert.deepEqual(await hestiaAsk('b'),{down:true});
  const unavailable = await call('a','/api/leases','POST',{repo:'test/repo',holder:{app:'test',id:'2'}});
  assert.equal(unavailable.ok,false);
  assert.equal(JSON.parse(await fs.readFile(path.join(root,'a','leases.json'))).leases.length,0);
  const sourceExit = once(children[0],'exit');
  children[0].kill();
  await sourceExit;
  const dir = path.join(root,'a');
  await fs.unlink(path.join(dir,'director.json'));
  const restarted = fork(new URL('../server.mjs',import.meta.url),[],{windowsHide:true,silent:true,execArgv:[],
    env:{...process.env,HOME:dir,LOCALAPPDATA:dir,APP_AI_DATA:path.join(dir,'hestia'),ATLAS_DATA:dir,ATLAS_PORT:'0'}});
  children.push(restarted); restarted.stdout.resume(); restarted.stderr.resume();
  const [{listening}] = await once(restarted,'message');
  const inactiveUrl = 'http://127.0.0.1:'+listening;
  const disabled = await (await fetch(inactiveUrl+'/api/director')).json();
  assert.equal(disabled.active,false);
  assert.equal(disabled.paired,true);
  assert.match(disabled.reason,/journal is missing/);
  assert.equal((await fetch(inactiveUrl+'/api/state')).status,200);
  assert.equal(await fs.readFile(path.join(dir,'director-paired'),'utf8'),'');
  await assert.rejects(fs.stat(path.join(dir,'director.json')),{code:'ENOENT'});
});

test('fresh and ambiguously paired Hubs serve their dashboards without claiming a director', {timeout:60000}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'director-inactive-'));
  t.after(() => fs.rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  for (const [name,config,paired,reason] of [
    ['fresh',{},false,/data home/],
    ['legacy',{handoverDevice:'a',handoverPeers:{b:{}}},true,/pairing/],
    ['configured',{director:{device:'a',peers:['b'],initialDirector:'a'}},true,/data home/],
    ['lost',{},true,/pairing/],
  ]) {
    const dir = path.join(root,name);
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir,'registry.json'),JSON.stringify(await isolatedRegistry()));
    if (name === 'lost') await fs.writeFile(path.join(dir,'director-paired'),'');
    else await fs.writeFile(path.join(dir,'config.json'),JSON.stringify(config));
    const child = fork(new URL('../server.mjs',import.meta.url),[],{windowsHide:true,silent:true,execArgv:[],
      env:{...process.env,PATH:dir,HOME:dir,LOCALAPPDATA:dir,APP_AI_DATA:path.join(dir,'hestia'),ATLAS_DATA:dir,ATLAS_DATA_HOME:'',ATLAS_LIB_UI_DIR:'',ATLAS_PORT:'0'}});
    child.stdout.resume(); child.stderr.resume();
    try {
      const [{listening}] = await once(child,'message');
      const url = 'http://127.0.0.1:'+listening;
      const status = await (await fetch(url+'/api/director')).json();
      assert.equal(status.active,false);
      assert.equal(status.paired,paired);
      assert.match(status.reason,reason);
      assert.equal((await fetch(url+'/api/state')).status,200);
      assert.equal((await fetch(url+'/api/leases')).status,409);
      if (name === 'configured') {
        assert.equal(await fs.readFile(path.join(dir,'director-paired'),'utf8'),'');
        const journal = JSON.parse(await fs.readFile(path.join(dir,'director.json'),'utf8'));
        assert.equal(journal.active,false);
        assert.equal(journal.phase,'uninitialized');
      }
    } finally { const exit = once(child,'exit'); child.kill(); await exit; }
  }
});
