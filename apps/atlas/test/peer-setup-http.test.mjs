import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {fileURLToPath} from 'node:url';

for (const paired of [true,false]) test('Devices setup authenticates both Hubs and preserves ' +
  (paired ? 'director membership' : 'standalone authority'), {timeout:30000}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-http-setup-'));
  const ids = ['laptop','pi'];
  const ports = {};
  const children = [];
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
    await fs.writeFile(path.join(data,'config.json'),JSON.stringify({
      handoverDevice:id,...(paired && {director:{device:id,peers:ids.filter(p => p !== id),initialDirector:'laptop'}}),
      repo:path.join(data,'checkout')
    }));
    await fs.writeFile(path.join(data,'fixture-serve.json'),JSON.stringify({TCP:{443:{HTTPS:true}},Web:{}}));
  }
  for (const id of ids) {
    const other = ids.find(v => v !== id);
    const child = fork(fileURLToPath(new URL('../server.mjs',import.meta.url)),[],{
      silent:true,windowsHide:true,execArgv:['--import',new URL('./fixtures/setup-transport.mjs',import.meta.url).href],
      env:{SystemRoot:process.env.SystemRoot,PATH:path.dirname(process.execPath),SELF:id,OTHER:other,
        HOME:path.join(dir,id),LOCALAPPDATA:path.join(dir,id),ATLAS_DATA:path.join(dir,id),ATLAS_PORT:ports[id],
        OTHER_DATA:path.join(dir,other)}
    });
    children.push(child); child.stdout.resume(); child.stderr.resume();
    await Promise.race([once(child,'message'),once(child,'exit').then(() => { throw Error('Hub exited'); })]);
  }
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
    assert.deepEqual(reply,{device:target,services:{atlas:'https://'+target+'.test.ts.net:8443/'}});
  }
  const identity = await (await fetch(peerBase+'/api/hub/identity')).json();
  assert.deepEqual(identity,{device:'pi',dns:'pi.test.ts.net',protocol:'atlas-hub-v1'});
  const serveFile = path.join(dir,'pi','fixture-serve.json');
  const serve = JSON.parse(await fs.readFile(serveFile));
  delete serve.Web['pi.test.ts.net:8443'];
  await fs.writeFile(serveFile,JSON.stringify(serve));
  const repaired = await setup('laptop','pi');
  assert.equal(repaired.status,200);
  assert.equal((await repaired.json()).services.atlas,'https://pi.test.ts.net:10000/');
  const config = JSON.parse(await fs.readFile(path.join(dir,'pi','config.json')));
  assert.deepEqual(config.director,paired ? {device:'pi',peers:['laptop'],initialDirector:'laptop'} : undefined);
});
