import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,fork} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {fileURLToPath} from 'node:url';

for (const paired of [true,false]) test('Devices setup authenticates both Hubs and preserves ' +
  (paired ? 'director membership' : 'standalone authority'), {timeout:90000}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-http-setup-'));
  const ids = ['laptop','pi'];
  const ports = {};
  const children = [];
  const gitBin = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which',['git'],
    {encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/)[0];
  const homeRepo = path.join(dir,'home.git'), seed = path.join(dir,'seed');
  const git = (...args) => execFileSync(gitBin,args,{stdio:'pipe',windowsHide:true});
  git('init','--bare','-b','main',homeRepo); git('init','-b','main',seed);
  git('-C',seed,'-c','user.name=Atlas','-c','user.email=atlas@localhost','commit','--allow-empty','-m','seed');
  git('-C',seed,'push',homeRepo,'HEAD:main');
  t.after(async () => {
    await Promise.all(children.filter(c => c.exitCode === null && c.signalCode === null).map(async c => {
      const stopped = once(c,'exit'); c.kill(); await stopped;
    }));
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  });
  for (const id of ids) {
    const listener = net.createServer().listen(0,'127.0.0.1');
    await once(listener,'listening');
    ports[id] = listener.address().port;
    await new Promise(resolve => listener.close(resolve));
    const data = path.join(dir,id);
    await fs.mkdir(path.join(data,'checkout','apps','atlas'),{recursive:true});
    await fs.writeFile(path.join(data,'checkout','apps','atlas','server.mjs'),'');
    if (id === 'laptop') {
      const lyra = path.join(data,'checkout','apps','lyra');
      await fs.mkdir(lyra,{recursive:true});
      await fs.writeFile(path.join(lyra,'atlas.json'),JSON.stringify({port:4800}));
    }
    await fs.writeFile(path.join(data,'config.json'),JSON.stringify({
      handoverDevice:id,...(paired && {director:{device:id,peers:ids.filter(p => p !== id),initialDirector:'laptop'}}),
      ...(paired && {lyraPeer:{initialOwner:'laptop',credentialsDir:path.join(data,'private-login')}}),
      repo:path.join(data,'checkout'),dataHome:homeRepo
    }));
    const status = {TCP:{443:{HTTPS:true}},Web:{}};
    if (id === 'pi') {
      status.TCP[8443] = {HTTPS:true};
      status.Web['pi.test.ts.net:8443'] = {Handlers:{'/hub/':{Proxy:'http://127.0.0.1:'+ports.pi}}};
    }
    await fs.writeFile(path.join(data,'fixture-serve.json'),JSON.stringify(status));
  }
  async function boot(id) {
    const other = ids.find(v => v !== id);
    const child = fork(fileURLToPath(new URL('../server.mjs',import.meta.url)),[],{
      silent:true,windowsHide:true,execArgv:['--import',new URL('./fixtures/setup-transport.mjs',import.meta.url).href],
      env:{SystemRoot:process.env.SystemRoot,PATH:path.dirname(gitBin),SELF:id,OTHER:other,ATLAS_FIXTURE_REAL_GIT:'1',
        ATLAS_HANDOVER_FIXTURE:'manual-pair-secret-for-isolated-fixture',
        HOME:path.join(dir,id),LOCALAPPDATA:path.join(dir,id),ATLAS_DATA:path.join(dir,id),ATLAS_PORT:ports[id],
        OTHER_DATA:path.join(dir,other),...(other === 'pi' && {FIXTURE_SSH_TARGET:'pi'})}
    });
    children.push(child); child.stdout.resume(); child.stderr.resume();
    await Promise.race([once(child,'message'),once(child,'exit').then(() => { throw Error('Hub exited'); })]);
  }
  for (const id of ids) await boot(id);
  async function setup(id,target,origin) {
    const base = 'http://127.0.0.1:'+ports[id];
    return fetch(base+'/api/handovers/setup',{method:'POST',headers:{Origin:origin || base,'Content-Type':'application/json'},
      body:JSON.stringify({target})});
  }
  assert.equal((await setup('laptop','pi','https://invalid.test')).status,403);
  const peerBase = 'http://127.0.0.1:'+ports.pi;
  const spoof = await fetch(peerBase+'/api/handovers/peer/bootstrap',{
    method:'POST',headers:{'Content-Type':'application/json','X-Atlas-Device':'laptop'},
    body:JSON.stringify({target:'pi'})
  });
  assert.equal(spoof.status,403);
  const checkout = path.join(dir,'pi','checkout','apps','atlas','server.mjs');
  await fs.rename(checkout,checkout+'.missing');
  const blocked = await setup('laptop','pi');
  assert.equal(blocked.status,409);
  assert.match((await blocked.json()).error,/verify installed Atlas checkout/);
  assert.deepEqual(await fs.readdir(path.join(dir,'pi','peer-credentials')),[]);
  await fs.rename(checkout+'.missing',checkout);
  const simultaneous = await Promise.all([setup('laptop','pi'),setup('pi','laptop')]);
  for (const response of simultaneous) assert.equal(response.status,200,await response.text());
  for (const [source,target] of [['laptop','pi'],['pi','laptop'],['laptop','pi']]) {
    const res = await setup(source,target);
    const reply = await res.json();
    assert.equal(res.status,200,JSON.stringify(reply));
    assert.deepEqual(reply,{device:target,services:{atlas:'https://'+target+'.test.ts.net:8443/'+(target === 'pi' ? 'hub/' : '')}});
  }
  const identity = await (await fetch(peerBase+'/api/hub/identity')).json();
  assert.deepEqual(identity,{device:'pi',dns:'pi.test.ts.net',protocol:'atlas-hub-v1'});
  const serveFile = path.join(dir,'pi','fixture-serve.json');
  const serve = JSON.parse(await fs.readFile(serveFile));
  delete serve.Web['pi.test.ts.net:8443'];
  await fs.writeFile(serveFile,JSON.stringify(serve));
  const refreshed = await (await fetch('http://127.0.0.1:'+ports.laptop+'/api/state?refresh=1')).json();
  assert.equal(refreshed.live.devices.find(d => d.id === 'pi').hub,null);
  assert.equal(refreshed.live.handovers.setup.pi.verified,false);
  assert.equal(refreshed.live.handovers.services.pi,undefined);
  const repaired = await setup('laptop','pi');
  assert.equal(repaired.status,200);
  assert.equal((await repaired.json()).services.atlas,'https://pi.test.ts.net:10000/');
  const config = JSON.parse(await fs.readFile(path.join(dir,'pi','config.json')));
  assert.deepEqual(config.director,paired ? {device:'pi',peers:['laptop'],initialDirector:'laptop'} : undefined);
  for (const [i,id] of ids.entries()) {
    const state = () => fetch('http://127.0.0.1:'+ports[id]+'/api/handovers').then(reply => reply.json());
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,id,'config.json'))).lyraPeer,
      paired ? {initialOwner:'laptop',credentialsDir:path.join(dir,id,'private-login')} : {});
    assert.equal((await state()).lyra.prepared,false);
    const stopped = once(children[i],'exit');
    children[i].kill();
    await stopped;
    await boot(id);
    const restored = await state();
    assert.equal(restored.lyra.prepared,false);
    assert.deepEqual(restored.peers.filter(p => ids.includes(p)),[ids[1-i]]);
    await assert.rejects(fs.stat(path.join(dir,id,'lyra-peer.json')),{code:'ENOENT'});
  }
  for (const [source,target] of [['pi','laptop'],['laptop','pi']]) {
    const reply = await setup(source,target);
    assert.equal(reply.status,200,await reply.text());
  }
  if (!paired) {
    await Promise.all(children.filter(c => c.exitCode === null && !c.signalCode).map(async child => {
      const done = once(child,'exit');
      child.kill(); await done;
    }));
    for (const id of ids) {
      const target = ids.find(other => other !== id);
      const file = path.join(dir,id,'config.json');
      const config = JSON.parse(await fs.readFile(file));
      config.handoverPeers = {[target]:{url:'http://127.0.0.1:'+ports[target],tokenEnv:'ATLAS_HANDOVER_FIXTURE',
        services:{athena:'https://'+target+'.test.ts.net:9443/old/'}}};
      await fs.writeFile(file,JSON.stringify(config));
    }
    for (const id of ids) await boot(id);
    const reply = await setup('laptop','pi');
    const result = await reply.json();
    assert.equal(reply.status,200,JSON.stringify(result));
    assert.deepEqual(result.services,{atlas:'https://pi.test.ts.net:10000/'});
  }
});
