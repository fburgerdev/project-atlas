import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { openDb } from '../../lyra/server/db.js';
import { inspectLyraLibrary } from '../../lyra/server/handover.js';
import { directorServiceFixture } from './fixtures/director-service.mjs';
import { privatePairing } from '../peer-pairing.mjs';

async function port() {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const value = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return value;
}

for (const mode of ['transfer','install','adopt','auto','recover','absent','bookmark']) test(
  mode === 'bookmark' ? 'Hub setup with offline Pi resumes interrupted bookmark reconciliation from laptop' :
  mode === 'recover' ? 'setup resumes after standalone stop and Atlas restart' :
  mode === 'absent' ? 'setup with no Lyra library or login leaves both peers idle' :
  mode === 'auto' ? 'setup adopts a single verified standalone library' :
  mode === 'adopt' ? 'dashboard adoption reconciles bookmark after refresh and restart' :
  mode === 'install' ? 'install twice prepares a standby without starting Lyra' :
  'two Atlas HTTP peers prepare, acquire and return supervised Lyra without a director', {timeout: process.platform === 'win32' ? 420000 : 180000}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-lyra-http-'));
  const install = mode === 'install', adopt = !install && mode !== 'transfer';
  const multi = ['auto','bookmark'].includes(mode);
  const piToken = randomBytes(32).toString('hex');
  const children = [];
  const restart = {};
  t.after(async () => {
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const done = once(child, 'exit'); child.kill(); await done;
    }));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8 });
  });
  const git = (...args) => execFileSync('git', args, { stdio: 'pipe', windowsHide: true });
  const remote = path.join(root,'origin.git'), seed = path.join(root,'seed');
  git('init','--bare','-b','main',remote); git('init','-b','main',seed);
  git('-C',seed,'-c','user.name=Atlas','-c','user.email=atlas@localhost','commit','--allow-empty','-m','seed');
  git('-C',seed,'push',remote,'HEAD:main');
  const token = randomBytes(32).toString('hex');
  const origins = {}, services = {};
  for (const id of ['a','b']) {
    origins[id] = 'http://127.0.0.1:' + await port();
    services[id] = 'http://127.0.0.1:' + await port();
  }
  const preload = path.join(root, 'fixture-network.mjs');
  await fs.writeFile(preload, `const request = globalThis.fetch;
    globalThis.fetch = (url, opts) => new URL(url).hostname === '127.0.0.1' ? request(url, opts) : Promise.reject(Error('offline fixture'));`);
  if (adopt) await fs.appendFile(preload, '\nimport ' + JSON.stringify(new URL('./fixtures/lyra-standalone.mjs', import.meta.url).href) + ';');
  const gitBin = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['git'],
    { encoding:'utf8', windowsHide:true }).trim().split(/\r?\n/)[0];
  for (const id of ['a','b']) {
    const other = id === 'a' ? 'b' : 'a', dir = path.join(root,id), repo = path.join(dir,'repo');
    const app = path.join(repo,'apps','lyra'), old = path.join(dir,'legacy');
    if (install) {
      const generic = path.join(repo,'apps','chronos');
      await fs.mkdir(generic,{recursive:true});
      await fs.writeFile(path.join(generic,'package.json'),'{}');
      await fs.writeFile(path.join(generic,'atlas.json'), JSON.stringify({ port: 4705, local:{start:['node','must-not-start.mjs']} }));
    }
    await fs.mkdir(path.dirname(app), {recursive:true});
    await fs.copyFile(fileURLToPath(new URL('../../model-provider.mjs',import.meta.url)), path.join(repo,'apps','model-provider.mjs'));
    await fs.cp(fileURLToPath(new URL('../../lyra/',import.meta.url)), app, {
      recursive:true, filter: source => path.basename(source) !== 'node_modules',
    });
    const sdk = path.join(app,'node_modules','@anthropic-ai','sdk');
    await fs.mkdir(sdk,{recursive:true});
    await fs.writeFile(path.join(sdk,'package.json'),'{"type":"module","exports":"./index.js"}');
    await fs.writeFile(path.join(sdk,'index.js'),'export default class {}');
    const mf = path.join(app,'atlas.json'), manifest = JSON.parse(await fs.readFile(mf));
    manifest.port = Number(new URL(services[id]).port);
    if (adopt) await fs.writeFile(path.join(dir,'fixture-serve.json'),JSON.stringify({
      TCP:{9443:{HTTPS:true}},Web:{[id+'.test.ts.net:9443']:{Handlers:{'/library/':{Proxy:services[id]}}}}
    }));
    await fs.writeFile(mf,JSON.stringify(manifest));
    if (multi) {
      privatePairing(dir).pair(other,'https://'+other+'.test.ts.net/',token);
      const routes = JSON.parse(await fs.readFile(path.join(dir,'fixture-serve.json')));
      routes.TCP[443] = {HTTPS:true};
      routes.Web[id+'.test.ts.net:443'] = {Handlers:{'/':{Proxy:origins[id]}}};
      await fs.writeFile(path.join(dir,'fixture-serve.json'),JSON.stringify(routes));
    }
    await fs.mkdir(old,{recursive:true});
    if (mode !== 'absent') await fs.writeFile(path.join(old,'spotify.local.json'),JSON.stringify({spotify_tokens:{refresh:'fixture-'+id}}),{mode:0o600});
    if (mode !== 'absent' && (id === 'a' || mode === 'adopt')) {
      const db = openDb(path.join(old,'music.db'));
      if (adopt) db.prepare('INSERT INTO kv VALUES (?,?)').run('mood',JSON.stringify(id));
      db.close();
    }
    const stale = path.join(dir,'previous-library');
    if (mode === 'recover' && id === 'a') {
      await fs.mkdir(stale);
      const db = openDb(path.join(stale,'music.db'));
      db.prepare('INSERT INTO kv VALUES (?,?)').run('mood',JSON.stringify('stale'));
      db.close();
      await fs.writeFile(path.join(stale,'spotify.local.json'),JSON.stringify({spotify_tokens:{refresh:'old-login'}}),{mode:0o600});
    }
    await fs.writeFile(path.join(dir,'config.json'), JSON.stringify({ repo, dataHome: remote, handoverDevice:id,
      ...(install && { director: {device:id, initialDirector:'a', peers:[other]} }),
      lyraPeer:{...(!multi && {initialOwner:'a'}),legacy:mode === 'recover' && id === 'a' ? [old,stale] : old},
      handoverPeers:multi ? (id === 'b' ? {pi:{url:'https://pi.test.ts.net/',tokenEnv:'ATLAS_HANDOVER_PI',
        services:{athena:'https://pi.test.ts.net/athena/'}}} : {}) : {[other]:{url:origins[other],
        tokenEnv:'ATLAS_HANDOVER_FIXTURE',services:adopt ? {} : {lyra:services[other]}}} }));
    const service = await directorServiceFixture(dir);
    let bin = path.dirname(gitBin);
    if (process.platform !== 'win32') {
      bin = path.join(dir,'service-bin');
      await fs.symlink(gitBin,path.join(bin,'git'));
      await fs.writeFile(path.join(bin,'systemctl'), `#!/bin/sh
case "$3" in
  atlas.service) echo UnitFileState=enabled; echo ActiveState=active; echo MainPID=$PPID; echo Restart=on-failure;;
  app-lyra.service)
    echo LoadState=loaded
    if [ -e "$HOME/fixture-active" ]; then
      echo UnitFileState=enabled; echo ActiveState=active
    else
      echo UnitFileState=disabled; echo ActiveState=inactive
    fi;;
  *) echo LoadState=not-found;;
esac
`, {mode:0o755});
    }
    const options = {windowsHide:true,silent:true,execArgv:[],env:{
      SystemRoot:process.env.SystemRoot || '', HOME:dir, LOCALAPPDATA:dir, ...service.env, PATH:bin,
      ATLAS_DATA:dir, ATLAS_PORT:new URL(origins[id]).port, ATLAS_HANDOVER_FIXTURE:token,
      ATLAS_HANDOVER_PI:piToken,
      ...(mode === 'bookmark' && id === 'a' && {FIXTURE_INTERRUPT_BOOKMARK:'1'}),
      ...(adopt && mode !== 'absent' && id === 'a' && {FIXTURE_STANDALONE:'1'}),
      ...(mode === 'recover' && {FIXTURE_INTERRUPT:'1'}),
      NODE_OPTIONS:'--import='+pathToFileURL(preload).href+(adopt ? ' --import='+new URL('./fixtures/setup-transport.mjs',import.meta.url).href : ''),
      ...(adopt && {SELF:id,OTHER:other,OTHER_DATA:path.join(root,other),ATLAS_FIXTURE_REAL_GIT:'1'}),
    }};
    restart[id] = async () => {
      const child = fork(new URL('../server.mjs',import.meta.url),[],options);
      children.push(child); child.stdout.resume(); child.stderr.resume();
      await Promise.race([once(child,'message'),once(child,'exit').then(() => { throw Error('Fixture Atlas exited'); })]);
    };
    await restart[id]();
  }
  async function post(id, operation, body) {
    const response = await fetch(origins[id]+'/api/handovers/'+operation,{method:'POST',
      headers:{'Content-Type':'application/json',Origin:origins[id]},body:JSON.stringify(body)});
    const result = await response.json(); assert.equal(response.status,200,JSON.stringify(result)); return result;
  }
  if (adopt) {
    const legacy = path.join(root,'a','legacy');
    const original = inspectLyraLibrary(legacy);
    if (multi) {
      for (const op of ['inspect-lyra','adopt-lyra','reconcile-lyra','finish-lyra']) {
        const response = await fetch(origins.b+'/api/handovers/peer/'+op,{method:'POST',
          headers:{'Content-Type':'application/json',Authorization:'Bearer '+piToken,'X-Atlas-Device':'pi'},
          body:JSON.stringify({devices:['a','b']})});
        assert.equal(response.ok,false);
        assert.match((await response.json()).error,/authenticated peer pi/);
      }
    }
    const target = mode === 'bookmark' ? 'b' : 'a';
    let setup = await post(target === 'b' ? 'a' : 'b','setup',{target});
    assert.equal(setup.services.lyra,'https://'+target+'.test.ts.net:9443/library/');
    if (mode === 'bookmark') {
      assert.match(setup.adoption.error,/fixture interrupted bookmark/);
      for (const id of ['a','b']) {
        const journal = JSON.parse(await fs.readFile(path.join(root,id,'lyra-peer.json')));
        assert.equal(journal.adoptionIntent.snapshot,original.snapshot);
        assert.equal(journal.owner,'a');
      }
      assert.equal((await fetch(services.a+'/api/health')).status,200);
      setup = await post('b','setup',{target:'a'});
    }
    if (multi) {
      assert.equal(setup.adoption.owner,'a',JSON.stringify(setup.adoption));
      const laptop = JSON.parse(await fs.readFile(path.join(root,'b','config.json')));
      assert.equal(laptop.handoverPeers.pi.services.athena,'https://pi.test.ts.net/athena/');
      assert.deepEqual(inspectLyraLibrary(legacy),original);
      const runtime = path.join(root,'a','data-project-atlas','apps','lyra');
      assert.deepEqual(await fs.readFile(path.join(runtime,'spotify.local.json')),await fs.readFile(path.join(legacy,'spotify.local.json')));
      assert.equal((await fetch(services.a+'/api/health')).status,200);
    }
    if (mode === 'absent') {
      assert.equal(setup.adoption,undefined);
      for (const id of ['a','b']) await assert.rejects(fs.access(path.join(root,id,'lyra-peer.json')), {code:'ENOENT'});
      return;
    }
    if (mode === 'recover') {
      assert.match(setup.adoption.error,/fixture interrupted after service stop/);
      await fs.access(path.join(root,'a','fixture-standalone-stopped'));
      const journal = JSON.parse(await fs.readFile(path.join(root,'a','lyra-peer.json')));
      assert.equal(journal.prepared,false);
      assert.equal(journal.adoptionSource,legacy);
      const stale = path.join(root,'a','previous-library');
      const previous = inspectLyraLibrary(stale);
      assert.notEqual(previous.snapshot,original.snapshot);
      assert.equal(journal.adoptionIntent.snapshot,original.snapshot);
      assert.deepEqual(inspectLyraLibrary(legacy),original);
      const exited = once(children[0],'exit');
      children[0].kill(); await exited; await restart.a();
      setup = await post('b','setup',{target:'a'});
      assert.equal(setup.adoption.owner,'a',JSON.stringify(setup.adoption));
      const runtime = path.join(root,'a','data-project-atlas','apps','lyra');
      assert.equal((await fetch(services.a + '/api/health')).status,200);
      assert.deepEqual(inspectLyraLibrary(legacy),original);
      assert.deepEqual(await fs.readFile(path.join(runtime,'spotify.local.json'),'utf8'),await fs.readFile(path.join(legacy,'spotify.local.json'),'utf8'));
      assert.deepEqual(inspectLyraLibrary(stale),previous);
      const db = openDb(path.join(runtime,'music.db'));
      try { assert.equal(db.prepare("SELECT value FROM kv WHERE key='mood'").get().value,'"a"'); } finally { db.close(); }
    }
    const preview = setup.adoption;
    if (mode !== 'adopt') assert.equal(preview.owner,'a',JSON.stringify(preview));
    else {
      assert.equal(preview.choices.length, 2);
      for (const id of ['a','b']) await assert.rejects(fs.access(path.join(root,id,'lyra-peer.json')), {code:'ENOENT'});
      const choice = preview.choices.find(row => row.device === 'a');
      assert.equal((await post('b','adopt-existing-lyra',{target:'a',choice})).owner,'a');
    }
    async function bookmark() {
      await checkStandby('b');
      const res = await new Promise((resolve,reject) => http.get(services.b+'/?album=4',
        {headers:{'sec-fetch-mode':'navigate','sec-fetch-dest':'document'}},resolve).on('error',reject));
      res.resume();
      assert.equal(res.statusCode,200);
      assert.equal(res.headers.location,undefined);
      assert.equal(res.headers['x-atlas-loopback'],'lyra');
      assert.ok(!JSON.parse(await fs.readFile(path.join(root,'b','config.json'))).run?.includes('lyra'));
    }
    if (mode === 'auto' && process.platform === 'linux') {
      // The old installer leaves its disabled unit behind after adoption.
      const unit = path.join(root,'a','.config/systemd/user/app-lyra.service');
      await fs.mkdir(path.dirname(unit),{recursive:true});
      await fs.writeFile(unit,'[Service]\nExecStart=node server/index.js\n');
      assert.equal((await fetch(services.a+'/api/health')).status,200);
      await bookmark();
      const stopped = once(children[0],'exit');
      children[0].kill();
      await stopped;
      await restart.a();
      await bookmark();
      await fs.stat(unit);
    }
    await bookmark();
    assert.equal((await fetch(origins.b+'/api/state?refresh=1')).status,200);
    await bookmark();
    const exited = once(children[1],'exit');
    children[1].kill(); await exited; await restart.b();
    await bookmark();
    if (mode === 'auto' && process.platform === 'linux') {
      // A real conflict must still block startup and must not be proxied.
      const owner = children.at(-2);
      const stopped = once(owner,'exit');
      owner.kill();
      await stopped;
      await fs.writeFile(path.join(root,'a','fixture-active'),'');
      await restart.a();
      const blocked = await fetch(services.b+'/');
      assert.equal(blocked.status,503);
      assert.match((await blocked.json()).error,/independent Lyra unit app-lyra.service/);
      await assert.rejects(fetch(services.a+'/api/health'));
    }
    return;
  }
  for (const id of (install ? ['a'] : ['a','b'])) {
    for (let i=0; i<100; i++) {
      try {
        await post('a', id === 'a' ? 'prepare-local' : 'prepare-peer', { target: id });
        break;
      }
      catch(error) { if (!/Runner is starting/.test(error.message) || i===99) throw error; await delay(50); }
    }
  }
  if (install) {
    for (const [app, device] of [['echo','unpaired'], ['browser','b']]) {
      const response = await fetch(origins.a + '/api/install', {method:'POST',
        headers:{'Content-Type':'application/json', Origin:origins.a}, body:JSON.stringify({app, device})});
      assert.equal(response.status,400,await response.text());
    }
    async function installOn(app, device) {
      const response = await fetch(origins.a + '/api/install', {method:'POST',
        headers:{'Content-Type':'application/json', Origin:origins.a}, body:JSON.stringify({app, device})});
      const receipt = await response.json();
      assert.equal(response.status,202,JSON.stringify(receipt));
      let job;
      for (let n = 0; n < 300; n++) {
        job = await (await fetch(origins.a + '/api/jobs/' + receipt.job)).json();
        if (job.state !== 'running') break;
        await delay(100);
      }
      assert.equal(job.state,'done',JSON.stringify(job));
    }
    for (let click = 0; click < 2; click++) {
      await installOn('echo','b');
      assert.equal((await fetch(services.a + '/api/health')).ok,true);
      await checkStandby('b');
      const standby = JSON.parse(await fs.readFile(path.join(root,'b','lyra-peer.json')));
      assert.equal(standby.owner,'a');
      assert.equal(standby.prepared,true);
      assert.ok(!JSON.parse(await fs.readFile(path.join(root,'b','config.json'))).run?.includes('lyra'));
      const timers = await fs.readFile(path.join(root,'b','timers.json'),'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return '{}';
      });
      assert.ok(!Object.keys(JSON.parse(timers)).some(id => id.startsWith('lyra:')));
      const { registry } = await (await fetch(origins.a + '/api/state')).json();
      assert.equal(registry.apps.find(app => app.path === 'apps/lyra').installs.filter(i => i.device === 'b' && i.prepared).length,1);
    }
    for (const device of ['a','b']) {
      await installOn('chronos',device);
      assert.ok(!JSON.parse(await fs.readFile(path.join(root,device,'config.json'))).run?.includes('chronos'));
    }
    return;
  }
  async function checkStandby(id) {
    // The worker releases the port before Atlas starts its local proxy.
    const deadline = Date.now() + 10000;
    for (;;) {
      let response;
      try { response = await fetch(services[id] + '/api/health'); }
      catch (error) {
        if (error.cause?.code !== 'ECONNREFUSED' || Date.now() >= deadline) throw error;
        await delay(100);
        continue;
      }
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('x-atlas-loopback'), 'lyra');
      return;
    }
  }
  const acquired = await post('b','acquire-lyra',{}).catch(async error => {
    const tail = await fs.readFile(path.join(root,'a','logs','lyra.log'),'utf8').catch(() => '');
    throw new Error(error.message + '\n' + tail.slice(-2400));
  });
  assert.equal(acquired.phase,'away');
  assert.equal((await fetch(origins.a+'/api/apps/lyra/api/health')).status,200);
  await checkStandby('a');
  const exited = once(children[0], 'exit');
  children[0].kill();
  await exited;
  await assert.rejects(post('b','move',{app:'lyra',target:'a'}), error => error.actual === 409);
  assert.equal((await fetch(services.b+'/api/health')).status,200);
  await restart.a();
  await checkStandby('a');
  await post('a','move',{app:'lyra',bringBack:acquired.id});
  assert.equal((await fetch(origins.b+'/api/apps/lyra/api/health')).status,200);
  await checkStandby('b');
});
