import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

const cli = path.resolve(import.meta.dirname,'../../../scripts/instance.mjs');
const git = (...args) => execFileSync('git',args,{encoding:'utf8'}).trim();

test('named workspaces reserve offline ports, publish separately and restart independently', {timeout:60000}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'atlas instances '));
  const env = {...process.env, ATLAS_INSTANCES_DIR:root, ATLAS_PORT:'4700', ATLAS_RUN:'dio',
    ATLAS_DATA_HOME:'wrong/repo', ATLAS_CONNECTIONS_DIR:path.join(root,'wrong'), MNEMO_PORT:'4730'};
  const command = (...args) => execFileSync(process.execPath,[cli,...args],{env,stdio:'pipe',encoding:'utf8'});
  const config = name => JSON.parse(fs.readFileSync(path.join(root,name,'config.json')));
  const children = new Set();
  const busy = net.createServer().listen(0,'127.0.0.1');
  await once(busy,'listening');
  async function stop(child) {
    if (child.exitCode === null && !child.signalCode) {
      const exited = once(child,'exit');
      child.kill('SIGTERM');
      await exited;
    }
    children.delete(child);
  }
  t.after(async () => {
    busy.close();
    await Promise.all([...children].map(stop));
    fs.rmSync(root,{recursive:true,force:true});
  });
  const start = name => {
    const args = name === 'blue' ? [path.join(root,name,'start.mjs')] : [cli,'start',name];
    const child = spawn(process.execPath,args,{env,stdio:'pipe'});
    children.add(child);
    child.output = '';
    for (const stream of [child.stdout,child.stderr]) stream.on('data',data => child.output += data);
    return child;
  };
  const get = async (c,route) => (await fetch('http://127.0.0.1:' + c.ports.atlas + '/api/' + route)).json();
  async function ready(child,c) {
    for (let i=0; i<150; i++) {
      if (child.exitCode !== null) assert.fail(child.output);
      const data = await get(c,'data').catch(()=>null);
      if (data?.apps.length === 2 && data.apps.every(a=>a.state === 'up') && (await get(c,'data/echo')).sha) return;
      await sleep(100);
    }
    assert.fail(child.output);
  }
  assert.throws(()=>command('install','busy','--local','--port',String(busy.address().port)), /unavailable/);
  command('install','red','--local');
  const red = config('red');
  assert.throws(()=>command('install','taken','--local','--port',String(red.ports.chronos)),/already assigned/);
  assert.throws(()=>command('install','same','--data',red.echoRepo,'--echo',red.dataHome),/dedicated/);
  command('install','blue','--local','--app',red.appRepo);
  const blue = config('blue');
  assert.notEqual(red.repo,blue.repo);
  assert.ok(Object.values(red.ports).every(p=>!Object.values(blue.ports).includes(p)));
  const data = path.join(root,'alternate-data.git'), echo = path.join(root,'alternate-echo.git');
  git('clone','-q','--bare',red.dataHome,data);
  git('init','-q','--bare','-b','main',echo);
  command('install','alternate','--app',red.repo,'--data',data,'--echo',echo,'--run','all');
  const alternate = config('alternate');
  assert.equal(alternate.appRepo,fs.realpathSync(red.repo));
  assert.equal(alternate.dataHome,fs.realpathSync(data));
  assert.equal(alternate.echoRepo,fs.realpathSync(echo));
  assert.ok(alternate.run.includes('hestia'));
  assert.ok(alternate.run.every(app => alternate.ports[app]));
  const first = start('red'), second = start('blue');
  await Promise.all([ready(first,red),ready(second,blue)]);
  for (const c of [red,blue]) {
    const {apps} = await get(c,'discovery');
    assert.deepEqual(Object.keys(apps).sort(),['atlas','chronos','mnemo']);
    for (const [name,url] of Object.entries(apps)) assert.equal(url,'http://127.0.0.1:'+c.ports[name]+'/');
    assert.equal(git('--git-dir',c.echoRepo,'show','main:Knowledge/Workspace.md'),'# '+c.instance);
    assert.equal(git('--git-dir',c.dataHome,'show','main:apps/mnemo/Core/Workspace.md'),'# '+c.instance);
  }
  const post = async (route,body) => {
    const response = await fetch('http://127.0.0.1:'+red.ports.atlas+'/api/'+route,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.ok(response.ok,await response.clone().text());
    return response.json();
  };
  const {job} = await post('install',{app:'dio',device:'red'});
  for (let i=0; i<50 && (await get(red,'jobs/'+job)).state === 'running'; i++) await sleep(50);
  assert.equal((await get(red,'jobs/'+job)).state,'done');
  assert.equal((await get(red,'discovery')).apps.dio,undefined);
  await post('run/dio/start',{});
  assert.equal((await get(red,'discovery')).apps.dio,'http://127.0.0.1:'+red.ports.dio+'/');
  await post('uninstall',{app:'dio',device:'red'});
  assert.throws(()=>command('start','red'),/unavailable/);
  const before = (await get(blue,'data')).apps.map(a=>a.pid);
  await stop(first);
  await ready(start('red'),red);
  assert.deepEqual((await get(blue,'data')).apps.map(a=>a.pid),before);
});
