import test from 'node:test';
import { unitFile } from '../deploy-script.mjs';
import { publishEcho } from '../echo-publish.mjs';
import { atlasSources } from '../../chronos/lib/sources.mjs';
import { directorServiceFixture } from './fixtures/director-service.mjs';
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

async function port() {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const value = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return value;
}
const post = (url, suffix, body, headers = {}) => fetch(url + suffix, { method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const rootDir = fileURLToPath(new URL('../../../', import.meta.url));

for (const paired of [false, true]) test(paired
  ? 'paired Atlas servers move the director, Athena and Chronos independently and retain stable app URLs'
  : 'SSH setup provisions an empty Hub, restarts it as standby, and hands Athena, Chronos and Ktesios there and back', { timeout: 240000 }, async t => {
  const locate = name => execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [name],
    { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)[0];
  let age, keygen;
  try { age = locate('age'); keygen = locate('age-keygen'); } catch { return t.skip('age is not installed'); }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-http-pair-'));
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const key = path.join(root, 'identity'), remote = path.join(root, 'bare.git');
  const git = locate('git');
  execFileSync(keygen, ['-o', key], { stdio: 'ignore', windowsHide: true });
  const peerKey = path.join(root,'b','age','keys.txt');
  if (!paired) {
    await fs.mkdir(path.dirname(peerKey),{recursive:true});
    execFileSync(keygen,['-o',peerKey],{stdio:'ignore',windowsHide:true});
  }
  execFileSync(git, ['init', '-q', '--bare', remote], { windowsHide: true });
  const bin = path.join(root, 'bin');
  await fs.mkdir(bin);
  if (process.platform !== 'win32') await fs.symlink(git, path.join(bin, 'git'));
  const trust = randomBytes(32).toString('hex');
  const urls = { a: 'http://127.0.0.1:' + await port(), b: 'http://127.0.0.1:' + await port() };
  // Full checkout runs also exercise the external desktop -> managed runner transition.
  const hestia = !paired && await fs.access(path.join(rootDir,'apps/hestia/node_modules/express')).then(() => true,() => false);
  const files = {a:await port(),b:await port()};
  const fakeLogin = hestia && process.platform === 'linux' && path.join(root,'fake-codex');
  if (fakeLogin) await fs.writeFile(fakeLogin,'#!'+process.execPath+'\n'+`
    const fs = require('node:fs');
    const signedIn = process.env.HOME + '/fixture-signed-in';
    if (process.argv[3] === 'status') {
      console.log(fs.existsSync(signedIn) ? 'Logged in using ChatGPT' : 'Not logged in');
    } else if (process.argv[3] === '--device-auth') {
      console.log('https://auth.openai.com/codex/device');
      console.log('WXYZ-9876');
      fs.writeFileSync(signedIn,'done');
    } else process.exitCode = 1;
  `,{mode:0o700});
  const inbox = {a:await port(),b:await port()};
  const profile = path.join(root,'a','app-ai');
  const calendars = { a: await port(), b: await port() };
  const services = { a: await port(), b: await port() };
  const occupied = http.createServer((req,res) => res.writeHead(418).end()).listen(services.b,'127.0.0.1');
  await once(occupied,'listening');
  if (!paired) await new Promise(done => occupied.close(done));
  t.after(() => occupied.close());
  const homeRepo = path.join(root, 'home.git');
  const sharedUrl = 'https://github.com/fburgerdev/data-project-atlas.git';
  const transferUrl = 'https://github.com/fburgerdev/data-transfer.git';
  const codeUrl = 'https://github.com/fburgerdev/project-atlas.git';
  const codeRemote = path.join(root,'code-origin.git'), gitConfig = path.join(root,'fixture.gitconfig');
  const run = (...args) => execFileSync(git,args,{windowsHide:true,stdio:'pipe'});
  const registry = {apps:[{id:'legacy',name:'Athena',repo:'fburgerdev/project-atlas',path:'apps/athena',requires:['test-key'],installs:[]},
    {id:'chronos',name:'Chronos',repo:'fburgerdev/project-atlas',path:'apps/chronos',requires:[],installs:[]}],
    connections:[],places:[],...(!paired && {deviceSsh:{b:'flo@hub',pi:'pi'}})};
  if (!paired) registry.apps.push({id:'ktesios',name:'Ktesios',repo:'fburgerdev/project-atlas',path:'apps/ktesios',requires:[],installs:[]});
  if (hestia) registry.apps.push({id:'dot',name:'Hestia',repo:'fburgerdev/project-atlas',path:'apps/hestia',
    requires:['llm','git'],installs:[{device:'pi',url:'https://pi.test.ts.net/'}]});
  {
    const seed = path.join(root, 'seed');
    run('init', '--bare', '-b', 'main', homeRepo);
    run('init', '-b', 'main', seed);
    if (!paired) {
      await fs.mkdir(path.join(seed,'apps','atlas'),{recursive:true});
      await fs.writeFile(path.join(seed,'apps','atlas','registry.json'),JSON.stringify(registry));
      run('-C',seed,'add','.');
      run('init','--bare','-b','main',codeRemote);
      for (const [url,local] of [[sharedUrl,homeRepo],[transferUrl,remote],[codeUrl,codeRemote]])
        run('config','--file',gitConfig,'url.'+local.replaceAll('\\','/')+'.insteadOf',url);
    }
    run('-C', seed, '-c', 'user.name=Atlas', '-c', 'user.email=a@example.test', 'commit', '--allow-empty', '-m', 'seed');
    run('-C', seed, 'push', homeRepo, 'HEAD:main');
  }
  const boot = {};
  const serviceLogs = {a:'',b:''};
  for (const id of ['a','b']) {
    const peer = id === 'a' ? 'b' : 'a', dir = path.join(root, id);
    const repo = path.join(dir, 'code');
    await fs.mkdir(path.join(repo,'apps'),{recursive:true});
    for (const rel of ['apps/codex-device-login.mjs','apps/codex-profile.mjs'])
      await fs.copyFile(path.join(rootDir,rel),path.join(repo,rel));
    for (const rel of ['apps/athena', 'apps/record-files.mjs', 'apps/clarification-key.mjs', 'apps/retirement.mjs', 'apps/atlas/guard.mjs', 'apps/atlas/mirror.mjs', 'apps/atlas/transfer-contracts.mjs', 'apps/hermes/lib/correspondence.mjs', 'apps/odysseus/src/main/privacy.js', 'apps/mnemo/lib', 'apps/atlas/client', 'apps/chronos', 'apps/echo-consumers.mjs', 'apps/model-provider.mjs', 'apps/workspace-tools.mjs', 'apps/agent-guide.mjs', 'apps/hermes/lib/classify.mjs', 'apps/hermes/lib/feed.mjs', 'apps/hermes/lib/chats.mjs', 'packages/lib-ui'])
      await fs.cp(path.join(rootDir, rel), path.join(repo, rel), { recursive: true });
    if (!paired) {
      for (const rel of ['apps/attachment-access.mjs','apps/ktesios'])
        await fs.cp(path.join(rootDir,rel),path.join(repo,rel),{recursive:true});
      const file = path.join(repo,'apps/ktesios/atlas.json');
      await fs.writeFile(file,JSON.stringify({...JSON.parse(await fs.readFile(file)),port:files[id]}));
    }
    if (hestia) {
      for (const rel of ['apps/talos','apps/hermes/lib/gmail-delivery.mjs'])
        await fs.cp(path.join(rootDir,rel),path.join(repo,rel),{recursive:true});
      const folder = path.join(repo,'apps/hestia');
      const file = path.join(folder,'atlas.json');
      await fs.cp(path.join(rootDir,'apps/hestia'),folder,{recursive:true,
        filter:f => !['test','node_modules'].includes(path.basename(f))});
      await fs.writeFile(file,JSON.stringify({...JSON.parse(await fs.readFile(file)),port:inbox[id]}));
    }
    const calendarPath = path.join(repo, 'apps/chronos/atlas.json');
    await fs.writeFile(calendarPath,JSON.stringify({...JSON.parse(await fs.readFile(calendarPath)), port:calendars[id]}));
    const mf = path.join(repo, 'apps/athena/atlas.json');
    const manifest = JSON.parse(await fs.readFile(mf));
    manifest.port = services[id];
    manifest.env = { ...manifest.env, HERMES_URL: 'http://127.0.0.1:1', HESTIA_URL: 'http://127.0.0.1:1', MNEMO_URL: 'http://127.0.0.1:1' };
    await fs.writeFile(mf, JSON.stringify(manifest));
    if (!paired) await fs.writeFile(path.join(dir,'fixture-serve.json'),JSON.stringify({TCP:{443:{HTTPS:true}},Web:{}}));
    await fs.writeFile(path.join(dir, 'registry.json'), JSON.stringify(registry));
    const fresh = !paired && id === 'b';
    const entry = fresh ? path.join(repo,'apps','atlas','server.mjs') : fileURLToPath(new URL('../server.mjs',import.meta.url));
    if (fresh) {
      for (const rel of ['apps/atlas','apps/mnemo/agent-default.md','apps/hermes/agent-default.md','apps/deadalus/agent-default.md'])
        await fs.cp(path.join(rootDir,rel),path.join(repo,rel),{recursive:true,filter:f => !['test','node_modules'].includes(path.basename(f))});
      run('init','-b','main',repo);
      run('-C',repo,'add','.');
      run('-C',repo,'-c','user.name=Atlas','-c','user.email=atlas@localhost','commit','-m','fixture runtime');
      run('-C',repo,'push',codeRemote,'main');
      run('-C',repo,'remote','add','origin',codeUrl);
    } else await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ repo, run: id === 'a' ? ['athena','chronos',...(paired ? [] : ['ktesios'])] : [],
      handoverRepo: remote, handoverDevice: id,
      ...(paired && { dataHome: homeRepo, director: { device: id, initialDirector: 'a', peers: [peer], appOwners: { athena: 'a', chronos:'a' } } }),
      ...(!paired ? {handoverRepo:transferUrl,dataHome:sharedUrl} : {handoverPeers: {
        [peer]:{url:urls[peer],tokenEnv:'ATLAS_HANDOVER_PAIR',services:{chronos:'http://127.0.0.1:'+calendars[peer]+'/',athena:'http://127.0.0.1:'+services[peer]+'/'}}}}),
    }));
    if (hestia) await fs.symlink(path.join(rootDir,'apps/hestia/node_modules'),path.join(repo,'apps/hestia/node_modules'),'junction');
    const service = paired || fresh ? await directorServiceFixture(dir,fresh ? path.join(repo,'apps','atlas') : undefined) : {env:{}};
    const childPath = process.platform === 'win32' ? path.dirname(git)
      : [path.join(dir, 'service-bin'), bin].join(path.delimiter);
    boot[id] = async () => {
      const child = fork(entry, [], { windowsHide: true, silent: true,
        execArgv: paired ? [] : ['--import',new URL('./fixtures/setup-transport.mjs',import.meta.url).href],
        env: { SystemRoot: process.env.SystemRoot || '', ...service.env, PATH: childPath,
          ...(fakeLogin && {APP_AI_CODEX_BIN:fakeLogin}),
          APP_AI_FAKE:'1',HOME: dir, LOCALAPPDATA: dir, ATLAS_DATA: dir, ATLAS_PORT: new URL(urls[id]).port, ATLAS_HANDOVER_PAIR: trust,
          ATLAS_FIXTURE_REAL_GIT:'1',SELF:id,OTHER:peer,OTHER_DATA:path.join(root,peer),
          ...(!paired && {GIT_CONFIG_GLOBAL:gitConfig, GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',
            ...(id === 'a' && {FIXTURE_SSH_TARGET:'flo@hub'})}),
          ATLAS_CONNECTIONS_DIR: path.join(dir, 'connections'), ATLAS_AGE: age, ATLAS_AGE_KEYGEN: keygen,
          ...(fresh ? {XDG_CONFIG_HOME:dir} : {ATLAS_AGE_IDENTITY:key}) } });
      children.push(child);
      for (const stream of [child.stdout,child.stderr]) stream.on('data',chunk => {
        serviceLogs[id] = (serviceLogs[id]+chunk).slice(-2000);
      });
      if (fresh) child.once('exit',code => { if (code === 75) boot[id]().catch(() => {}); });
      await Promise.race([once(child, 'message'), once(child, 'exit').then(() => { throw new Error('Atlas '+id+' exited at startup '+serviceLogs[id]); })]);
    };
    await boot[id]();
  }
  const state = id => fetch(urls[id] + '/api/handovers').then(r => r.json());
  if (paired) {
    const locations = urls.b + '/api/repo-locations';
    const local = await (await fetch(locations)).json();
    assert.equal(local.device,'b');
    assert.deepEqual(Object.keys(local.repos),['app','data','echo']);
    assert.equal(local.repos.data.folder,path.join(root,'b','data-project-atlas'));
    const primary = await (await fetch(locations + '?device=a')).json();
    assert.equal(primary.device,'a');
    assert.equal(primary.repos.echo.folder,path.join(root,'a','echo-published.git'));
    assert.equal((await fetch(locations + '?device=unknown')).status,404);
    assert.equal((await fetch(locations,{headers:{forwarded:'for=unknown'}})).status,403);
    assert.equal((await post(urls.b,'/api/repo-locations/open',{id:'app'})).status,403);
    assert.equal((await post(urls.b,'/api/repo-locations/open',{id:'../elsewhere'},{Origin:urls.b})).status,404);
    const set = (provider, origin) => post(urls.b, '/api/workspace-model', {provider}, {Origin:origin});
    assert.equal((await set('codex','http://example.test')).status,403);
    assert.equal((await set('other',urls.b)).status,400);
    assert.equal((await set('codex',urls.b)).status,200);
    assert.equal((await (await fetch(urls.a + '/api/workspace-model')).json()).provider,'codex');
    assert.equal((await set('',urls.b)).status,200);
  }
  if (!paired) {
    const dest = path.join(root,'b');
    await assert.rejects(fs.access(path.join(dest,'config.json')),{code:'ENOENT'});
    const from = (await (await fetch(urls.a+'/api/director')).json());
    const setup = () => post(urls.a,'/api/handovers/setup',{target:'b'},{Origin:urls.a});
    const wrongIdentity = await setup();
    assert.equal(wrongIdentity.status,409);
    assert.match((await wrongIdentity.json()).error,/decrypt/);
    await assert.rejects(fs.access(path.join(dest,'config.json')),{code:'ENOENT'});
    // Install the matching synthetic service key where this fixture's service reads it.
    await fs.copyFile(key,peerKey);
    const deny = path.join(dest,'fixture-deny-push');
    await fs.writeFile(deny,'');
    const noWrite = await setup();
    assert.equal(noWrite.status,409);
    assert.match((await noWrite.json()).error,/repository write access/);
    await assert.rejects(fs.access(path.join(dest,'config.json')),{code:'ENOENT'});
    assert.equal(children.length,2);
    await fs.unlink(deny);
    await fs.writeFile(path.join(dest,'fixture-use-gh'),'');
    const reply = await setup();
    assert.equal(reply.status,200,(await reply.text())+'\n'+serviceLogs.b);
    const saved = JSON.parse(await fs.readFile(path.join(dest,'config.json')));
    assert.equal(saved.repo,await fs.realpath(path.join(dest,'code')));
    assert.equal(saved.dataHome,sharedUrl); assert.equal(saved.handoverDevice,'b');
    assert.equal(saved.bootstrapGitHubCli,true);
    assert.equal(saved.bootstrapStandby,'a'); assert.equal(saved.director,undefined);
    assert.equal((await (await fetch(urls.b+'/api/director')).json()).active,false);
    assert.equal((await post(urls.b,'/api/data/save',{}, {Origin:urls.b})).status,409);
    assert.equal((await (await fetch(urls.a+'/api/director')).json()).epoch,from.epoch);
    assert.equal(children.length,3);
    assert.equal((await setup()).status,200); assert.equal(children.length,3);
    const staged = await post(urls.a,'/api/install',{app:'legacy',device:'b'},{Origin:urls.a});
    assert.equal(staged.status,202,await staged.clone().text());
    const {job} = await staged.json();
    let status;
    for (let i=0;i<100;i++) {
      status = await (await fetch(urls.a+'/api/jobs/'+job)).json();
      if (status.state !== 'running') break;
      await delay(50);
    }
    assert.equal(status.state,'done',JSON.stringify(status));
    assert.ok(!(await state('b')).eligible.includes('athena'));
    const snapshot = (await (await fetch(urls.a+'/api/state')).json()).registry;
    const install = snapshot.apps.find(app => app.id === 'legacy').installs.find(i => i.device === 'b');
    Object.assign(install,{local:false,url:'https://b.test.ts.net:9443/obsolete/'});
    const updated = await fetch(urls.a+'/api/registry',{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(snapshot)});
    assert.equal(updated.status,200,await updated.text());
  }
  for (let i = 0; i < 200 && !(await state('a')).eligible.includes('athena'); i++) await delay(50);
  assert.ok((await state('a')).eligible.includes('athena'));
  assert.ok(!JSON.stringify(await state('a')).includes(trust));
  const ready = async response => { assert.equal(response.status, 200, await response.clone().text()); return response.json(); };
  if (paired) {
    const changeChatgpt = body => post(urls.b,'/api/chatgpt',body,{Origin:urls.b});
    const {accounts:[account]} = await ready(await changeChatgpt({
      action:'add',name:'Fixture',email:'fixture@example.com',
    }));
    await ready(await changeChatgpt({action:'assign',id:account.id}));
    assert.equal((await ready(await fetch(urls.a+'/api/chatgpt'))).assignment,account.id);
    assert.equal((await fetch(urls.b+'/api/chatgpt/assignment')).status,409);
    await ready(await changeChatgpt({action:'remove',id:account.id}));
    assert.deepEqual(await ready(await fetch(urls.a+'/api/chatgpt/assignment')),{id:'none'});
  }
  const move = body => post(urls.a, '/api/handovers/move', body, { Origin: urls.a });
  const body = { app: 'athena', target: 'b' };
  const spoof = await post(urls.b, '/api/handovers/peer/prepare', {}, { 'X-Atlas-Device': 'a' });
  assert.equal(spoof.status, 403);
  const inventory = '/api/handovers/peer/instances';
  assert.equal((await post(urls.a, inventory, {}, { 'X-Atlas-Device': 'b' })).status, 403);
  const dashboard = await (await fetch(urls.b + '/api/state?refresh=1')).json();
  const remoteApp = dashboard.live.runningInstances.find(row => row.key === 'legacy@a');
  assert.equal(remoteApp?.status, 'running');
  if (remoteApp.openUrl) assert.equal(remoteApp.openUrl,'http://127.0.0.1:'+services.b+'/');
  assert.equal(remoteApp.previewUrl, null);
  assert.equal((await post(urls.a, '/api/handovers/move', body, { Origin: 'http://elsewhere.test' })).status, 403);
  const provide = async id => {
    const dir = path.join(root, id, 'connections');
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'test-key.json'), JSON.stringify({ provides: 'test-key', type: 'key', key: 'synthetic-test-fixture' }));
  };
  assert.match((await (await move(body)).json()).error, /Missing local connection/);
  await provide('a');
  assert.match((await (await move(body)).json()).error, /Missing local connection/);
  const retry = (await state('a')).records.athena.id;
  assert.equal((await fetch('http://127.0.0.1:' + services.a + '/api/health')).status, 200);
  await provide('b');
  if (paired) try {
    const refused = await move({...body,retry});
    assert.equal(refused.status,409);
    assert.match((await refused.json()).error,/port is held/);
    assert.equal((await state('a')).records.athena.phase,'checking');
    assert.equal((await fetch('http://127.0.0.1:'+services.a+'/api/health')).status,200);
  } finally { await new Promise(resolve => occupied.close(resolve)); }
  const stable = Object.fromEntries(Object.entries(urls).map(([id, url]) => [id, url + '/api/apps/athena/']));
  const serveFile = path.join(root,'b','fixture-serve.json');
  if (!paired) {
    const serve = JSON.parse(await fs.readFile(serveFile));
    // Paired apps use the existing Atlas endpoint, independently of any
    // older app-specific Serve mapping that appears or disappears.
    assert.equal(serve.Web['b.test.ts.net:10000'],undefined);
    serve.TCP[14443] = {HTTPS:true};
    serve.Web['b.test.ts.net:14443'] = {Handlers:{'/athena/':{Proxy:'http://127.0.0.1:'+services.b}}};
    await fs.writeFile(serveFile,JSON.stringify(serve));
  }
  async function checkRoutes() {
    for (const id of ['a','b']) {
      assert.equal((await ready(await fetch(urls[id] + '/api/discovery/athena'))).url, 'http://127.0.0.1:'+services[id]+'/');
      await ready(await fetch('http://127.0.0.1:'+services[id]+'/api/health'));
      await ready(await fetch(stable[id] + 'api/health'));
    }
  }
  async function directorMove(id, target) {
    return ready(await post(urls[id], '/api/director/move', { target }, { Origin: urls[id] }));
  }
  if (paired) {
    await checkRoutes();
    const change = {revision:0,op:'add',type:'area',title:'paired fixture'};
    assert.equal((await post(stable.b, 'api/trees/gtd', change)).status,403);
    await ready(await post(stable.a, 'api/trees/gtd', change));
  }
  if (paired) {
    const moved = await move({ ...body, retry });
    assert.equal(moved.status, 200, await moved.text());
  } else {
    // An unreachable SSH alias only blocks Athena when it may host a copy.
    const snapshot = (await (await fetch(urls.a+'/api/state')).json()).registry;
    const entry = snapshot.apps.find(app => app.id === 'legacy');
    const sync = async () => {
      const result = await fetch(urls.a+'/api/registry',{method:'PUT',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(snapshot)});
      assert.equal(result.status,200,await result.text());
    };
    entry.installs.push({device:'pi',url:'https://pi.test.ts.net/athena/'});
    await sync();
    const blocked = await move({...body,retry});
    assert.equal(blocked.status,409);
    assert.match((await blocked.json()).error,/pi/);
    const pending = (await state('a')).records.athena;
    assert.equal(pending.to,'b');
    assert.equal(pending.phase,'checking');
    assert.equal(pending.id,retry);
    entry.installs.pop();
    await sync();
    // An Atlas update restarts the sender and replays its saved transfer.
    const stopped = once(children[0],'exit');
    children[0].kill();
    await stopped;
    await boot.a();
    let resumed;
    for (let i=0;i<200;i++) {
      resumed = (await state('a')).records.athena;
      if (resumed.phase === 'away') break;
      await delay(50);
    }
    assert.equal(resumed.phase,'away',JSON.stringify(resumed)+'\n'+serviceLogs.a);
    assert.equal(resumed.id,retry);
    assert.equal(resumed.to,'b');
  }
  const lookup = await (await fetch(urls.a + '/api/discovery/athena')).json();
  assert.equal(lookup.url, 'http://127.0.0.1:'+services.a+'/');
  const proxied = await fetch(lookup.url+'api/health');
  assert.equal(proxied.headers.get('x-atlas-loopback'),'athena');
  await ready(proxied);
  // Healthy browser bookmarks do not prove app-to-app reads work. Exercise
  // the exact private contracts Hestia and Chronos need across the pair.
  const treeUrl = lookup.url+'api/trees/gtd';
  const client = {'X-Atlas-Client':'hestia'};
  const tree = await ready(await fetch(treeUrl,{headers:client}));
  const sources = await atlasSources(urls.a)();
  assert.equal(sources.athena.error,null);
  assert.equal(sources.athena.enabled,true);
  if (paired) {
    assert.equal(tree.nodes[0].title,'paired fixture');
    assert.ok(sources.athena.nodes.some(row=>row.title==='paired fixture'));
  }
  for (const headers of [{},{...client,Origin:lookup.url.slice(0,-1)},
      {...client,'sec-fetch-site':'same-origin'}, {'X-Atlas-Service-Client':'hestia'}]) {
    assert.equal((await fetch(treeUrl,{headers})).status,403);
  }
  assert.equal((await post(lookup.url,'api/trees/gtd',{revision:tree.revision,op:'add',type:'area',title:'forbidden'},client)).status,403);
  assert.equal((await fetch(lookup.url+'api/inspector/data',{headers:client})).status,403);
  if (!paired) {
    const serve = JSON.parse(await fs.readFile(serveFile));
    delete serve.Web['b.test.ts.net:14443'];
    await fs.writeFile(serveFile,JSON.stringify(serve));
    const refreshed = await (await fetch(urls.a+'/api/state?refresh=1')).json();
    assert.equal(refreshed.live.handovers.services.b.athena,lookup.url);
    assert.equal(refreshed.live.runningInstances.find(row => row.key === 'legacy@b')?.openUrl,lookup.url);
    assert.equal((await ready(await fetch(urls.a+'/api/discovery/athena'))).url,lookup.url);
    await ready(await fetch(lookup.url+'api/health'));
  }
  if (paired) {
    await checkRoutes();
    assert.equal((await ready(await fetch(stable.b + 'api/trees/gtd'))).nodes[0].title, 'paired fixture');
    const lease = await ready(await post(urls.b, '/api/leases', {repo:'test/pair',holder:{app:'test',id:'fixture'}}));
    assert.ok(lease.granted);
    const blocked = await post(urls.b,'/api/director/move',{target:'b'},{Origin:urls.b});
    const targetChanges = execFileSync(git, ['-C', path.join(root,'b','data-project-atlas'), 'status', '--porcelain', '--untracked-files=all'], {encoding:'utf8',windowsHide:true});
    assert.match((await blocked.json()).error,/leases/, 'Expected lease blocker. Target changes: ' + targetChanges);
    assert.equal((await fetch(urls.b + '/api/leases/' + lease.id,{method:'DELETE'})).status,200);
    await ready(await post(urls.b,'/api/director/retry',{}, {Origin:urls.b}));
    assert.equal((await ready(await fetch(urls.a + '/api/director'))).active,false);
    await checkRoutes();
    const old = children[0], done = once(old,'exit');
    old.kill(); await done;
    await ready(await fetch(stable.b + 'api/health'));
    await boot.a();
    // Wait for the restarted runner to finish checking its owner with b
    // before deliberately disconnecting the director.
    for (let i=0;i<200 && !(await state('a')).eligible.includes('chronos');i++) await delay(50);
    assert.equal((await ready(await fetch(urls.a + '/api/director'))).active,false);
    await ready(await fetch('http://127.0.0.1:' + services.a + '/api/health'));
    await checkRoutes();
    const current = children[1], offline = once(current, 'exit');
    current.kill(); await offline;
    assert.equal((await fetch(stable.a + 'api/health')).status,503);
    const refused = await post(urls.a, '/api/leases', {repo:'test/disconnected',holder:{app:'test',id:'offline'}});
    assert.equal(refused.ok,false);
    await boot.b();
    for (let i = 0; i < 200 && !(await state('b')).eligible.includes('athena'); i++) await delay(50);
    await checkRoutes();
    await directorMove('a','a');
  }
  // A second independent app uses the same paired destination and return
  // protocol while Athena remains live on b. The SSH-only pi stays unrelated.
  const source = await state('a');
  assert.ok(source.eligible.includes('chronos'), JSON.stringify(source.blockers));
  assert.deepEqual(source.apps.chronos.peers, ['b']);
  if (!paired) await fs.writeFile(path.join(root,'b','fixture-deny-serve'),'');
  const calendar = paired
    ? await ready(await post(urls.b, '/api/handovers/move', {app:'chronos', acquire:'a'}, {Origin:urls.b}))
    : await ready(await move({app:'chronos', target:'b'}));
  assert.equal(calendar.phase, 'away');
  assert.equal((await state('b')).owners.chronos, 'b');
  assert.equal((await state('b')).records.athena.phase, 'here');
  await ready(await fetch('http://127.0.0.1:'+calendars.b+'/api/health'));
  await ready(await fetch('http://127.0.0.1:'+calendars.a+'/api/health'));
  if (!paired) {
    const refreshed = await ready(await fetch(urls.a+'/api/state?refresh=1'));
    // Standby can poll the active publisher but cannot publish or grant
    // browser-origin access to the private Echo channel.
    const remote = path.join(root,'echo.git');
    run('init','--bare','-b','main',remote);
    const options = {remote,cacheDir:path.join(root,'a','echo-published.git')};
    const initial = await publishEcho(out=>fs.writeFile(path.join(out,'README.md'),'initial'),options);
    const current = await publishEcho(async out=>{
      await fs.mkdir(path.join(out,'Echo/records'),{recursive:true});
      await fs.writeFile(path.join(out,'Echo/records/one.json'),JSON.stringify({id:'one',source:'hestia'}));
    },options);
    const route = urls.b + '/api/echo/';
    const notes = path.join(root,'a','data-project-atlas','apps','mnemo');
    for (const layer of ['Core','Threads']) {
      await fs.mkdir(path.join(notes,layer),{recursive:true});
      await fs.writeFile(path.join(notes,layer,'Fixture.md'),'Revised workshop details');
    }
    const context = (headers) => post(urls.b,'/api/athena/context',{query:'workshop'},headers);
    assert.equal((await context({Origin:urls.b})).status,403);
    const matches = (await ready(await context())).results;
    assert.deepEqual(matches.map(n=>n.path),['Core/Fixture.md']);
    assert.deepEqual(matches[0].snippet,{line:1,text:'Revised workshop details'});
    for (const layer of ['Core','Threads']) await fs.unlink(path.join(notes,layer,'Fixture.md'));
    assert.equal(matches[0].text,undefined);
    assert.equal((await ready(await fetch(route+'revision'))).revision,current.sha);
    assert.ok((await ready(await fetch(route+'diff?from='+initial.sha+'&to='+current.sha))).changes.some(c=>c.record.id==='one'));
    assert.equal((await fetch(route+'revision',{headers:{Origin:urls.b}})).status,403);
    assert.equal((await post(urls.b,'/api/echo/update',{})).status,409);
    const address = refreshed.live.handovers.services.b.chronos;
    assert.match(address,/^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal((await ready(await fetch(address+'api/health'))).app,'chronos');
    assert.equal((await fetch(address)).status,200);
    assert.equal((await fetch(address+'api/health',{headers:{Origin:'https://other.invalid'}})).status,403);
    assert.equal((await post(urls.b,'/api/handovers/peer/relay',{})).status,403);
  }
  await ready(await move({app:'chronos',bringBack:calendar.id}));
  assert.equal((await state('a')).records.chronos.phase,'here');
  if (!paired) {
    const body = {app:'ktesios',target:'b'};
    if (process.platform === 'linux') {
      const file = path.join(root,'b','systemd/user/app-ktesios.service');
      await fs.mkdir(path.dirname(file),{recursive:true});
      await fs.writeFile(file,'');
      assert.match((await (await move(body)).json()).error,/independent systemd service/);
      assert.equal(await fs.readFile(file,'utf8'),'');
      assert.equal((await fetch('http://127.0.0.1:'+files.a+'/api/health')).status,200);
      const manifest = JSON.parse(await fs.readFile(path.join(root,'b','code/apps/ktesios/atlas.json')));
      await fs.writeFile(file,unitFile({name:'app-ktesios',manifest,port:files.b,
        about:'Private server files',workdir:'project-atlas/apps/ktesios'}));
      body.retry = (await state('a')).records.ktesios.id;
    }
    const moved = await ready(await move(body));
    if (process.platform === 'linux') {
      const file = path.join(root,'b','systemd/user/app-ktesios.service');
      await assert.rejects(fs.stat(file),{code:'ENOENT'});
      assert.match(await fs.readFile(file+'.atlas-retired','utf8'),/Private server files/);
      await fs.stat(path.join(root,'b','fixture-disabled'));
    }
    const address = (await state('a')).services.b.ktesios;
    assert.equal((await ready(await fetch(address+'api/files'))).available,false);
    assert.equal((await fetch(address,{headers:{'tailscale-user-login':'spoof'}})).status,403);
    await ready(await move({app:'ktesios',bringBack:moved.id}));
  }
  if (hestia) {
    const vault = path.join(root,'b','apps','hestia','mnemo');
    const publish = {from:vault,ref:'main'};
    assert.equal((await post(urls.b,'/api/data/merge',publish)).status,403);
    await fs.mkdir(profile,{recursive:true});
    await fs.writeFile(path.join(profile,'config.json'),JSON.stringify({dataRepo:'',port:inbox.a,
      google:{clientId:'fixture-id',clientSecret:'fixture-client'}}));
    await fs.writeFile(path.join(profile,'google-token.json'),JSON.stringify({refresh_token:'fixture-refresh',
      email:'example@example.test',access_token:'never-transfer',unrelated:'leave-here'}));
    await fs.writeFile(path.join(profile,'scratchpad.md'),'fixture conversation');
    const launch = () => fork(path.join(rootDir,'apps/hestia/server/index.js'),[],{silent:true,env:{
      PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,HOME:path.dirname(profile),APP_AI_FAKE:'1',APP_AI_BRAIN_REPO:path.join(root,'empty.git'),
      APP_AI_DATA:profile,APP_AI_PORT:String(inbox.a),APP_AI_DATA_REPO:''}});
    const desktop = launch();
    children.push(desktop);
    const local = 'http://127.0.0.1:'+inbox.a;
    for (let i=0;i<100 && !await fetch(local+'/api/health').catch(() => null);i++) await delay(50);
    assert.equal((await post(local,'/api/atlas-handover',{}, {Origin:local})).status,403);
    const available = await state('a');
    assert.ok(available.eligible.includes('hestia'));
    assert.deepEqual(available.apps.hestia.peers,['b']);
    const response = await move({app:'hestia',target:'b'});
    if (!response.ok) t.diagnostic(await fs.readFile(path.join(root,'b','logs','hestia.log'),'utf8').catch(()=>''));
    const moved = await ready(response);
    assert.equal(desktop.exitCode,0);
    const remoteProfile = path.join(root,'b','apps','hestia');
    assert.equal(await fs.readFile(path.join(remoteProfile,'scratchpad.md'),'utf8'),'fixture conversation');
    const grant = JSON.parse(await fs.readFile(path.join(remoteProfile,'google-token.json')));
    assert.deepEqual(grant,{atlasClient:{clientId:'fixture-id',clientSecret:'fixture-client'},
      refresh_token:'fixture-refresh',email:'example@example.test',scope:''});
    assert.ok(!JSON.stringify(await state('b')).includes('fixture-refresh'));
    const route = (await state('a')).services.b.hestia;
    assert.ok((await ready(await fetch(route+'api/health'))).ok);
    const connected = await ready(await fetch(route+'api/connections'));
    assert.equal(connected.google.connected,true);
    const auth = await fetch(route+'auth/google',{redirect:'manual'});
    assert.equal(new URL(auth.headers.get('location')).searchParams.get('redirect_uri'),route+'auth/google/callback');
    assert.ok(!JSON.stringify(connected).includes('fixture-refresh'));
    assert.equal((await post(route,'api/providers/codex/login',{}, {Origin:new URL(route).origin})).status,403);
    assert.equal((await post(route,'api/atlas-handover',{}, {Origin:new URL(route).origin})).status,403);
    // The Hub has no general data authority. Its local Hestia can still
    // publish a sparse vault commit through the original Director.
    for (let i=0;i<100 && !await fs.stat(path.join(vault,'.git/index')).catch(()=>null);i++) await delay(50);
    await fs.stat(path.join(vault,'.git/index'));
    const note = 'apps/mnemo/Threads/2026-12-13 Prüfung.md';
    await fs.mkdir(path.dirname(path.join(vault,note)),{recursive:true});
    const content = 'Thread: fixture\n' + 'grün 🌱\n'.repeat(10000);
    await fs.writeFile(path.join(vault,note),content);
    run('-C',vault,'add','--sparse',note);
    run('-C',vault,'-c','user.name=Hestia','-c','user.email=hestia@example.test','commit','-m','Fixture update');
    const commit = String(run('-C',vault,'rev-parse','HEAD')).trim();
    assert.equal((await post(urls.b,'/api/data/merge',publish,{Origin:urls.b})).status,403);
    assert.equal((await post(urls.b,'/api/data/merge',{from:profile,ref:'main'})).status,409);
    const wrongIdentity = path.join(root,'b','fixture-other-user');
    await fs.writeFile(wrongIdentity,'');
    assert.match((await (await post(urls.b,'/api/data/merge',publish)).json()).error,/Matching personal devices/);
    await fs.unlink(wrongIdentity);
    await fs.writeFile(path.join(root,'b','fixture-lose-vault-reply'),'');
    const lost = await post(urls.b,'/api/data/merge',publish);
    assert.equal(lost.status,400);
    assert.match((await lost.json()).error,/no data home/i);
    run('-C',homeRepo,'merge-base','--is-ancestor',commit,'main');
    assert.equal(String(run('-C',homeRepo,'show','main:'+note)),content);
    assert.equal((await ready(await post(urls.b,'/api/data/merge',publish))).same,true);
    if (fakeLogin) {
      const challenge = await ready(await post(route,'api/providers/codex/login',{},
        {Origin:new URL(route).origin,'sec-fetch-site':'same-origin'}));
      assert.deepEqual(challenge,{code:'WXYZ-9876'});
      // The code is issued before the CLI finishes signing in on the Hub.
      const status = async () => (await ready(await fetch(route+'api/providers?fresh=1'))).codex;
      let login = await status();
      const deadline = Date.now()+10000;
      while (!login.signedIn && Date.now()<deadline) {
        await delay(50);
        login = await status();
      }
      assert.equal(login.signedIn,true,login.how);
      await fs.stat(path.join(root,'b','fixture-signed-in'));
      await assert.rejects(fs.stat(path.join(root,'a','fixture-signed-in')),{code:'ENOENT'});
    }
    const WebSocket = createRequire(new URL('../../hestia/package.json',import.meta.url))('ws');
    const walk = route.replace('http:','ws:')+'walk/ws';
    const unauthenticated = new WebSocket(urls.b.replace('http:','ws:')+'/api/handovers/peer/relay',
      {headers:{'X-Atlas-Device':'a','X-Atlas-Service':'hestia'}});
    await once(unauthenticated,'error');
    const foreign = new WebSocket(walk,{origin:'https://other.invalid'});
    await once(foreign,'error');
    const voice = new WebSocket(walk,{origin:local,handshakeTimeout:5000});
    await once(voice,'open');
    const pong = once(voice,'pong');
    voice.ping('test audio');
    assert.equal(String((await pong)[0]),'test audio');
    const ended = once(voice,'close');
    const duplicate = launch();
    children.push(duplicate);
    assert.equal((await once(duplicate,'exit'))[0],0);
    await ready(await move({app:'hestia',bringBack:moved.id}));
    assert.equal((await post(urls.b,'/api/data/merge',publish)).status,403);
    await ended;
    assert.ok((await ready(await fetch(local+'/api/health'))).ok);
    assert.equal(route,local+'/');
    assert.equal((await fetch(route+'api/health')).headers.has('x-atlas-loopback'),false);
  }
  const returned = await move({ app: 'athena', bringBack: retry });
  assert.equal(returned.status, 200, await returned.text());
  assert.equal((await state('a')).records.athena.phase, 'here');
  assert.equal((await state('b')).records.athena.phase, 'away');
  if (!paired) {
    assert.equal((await fetch(urls.b+'/api/echo/revision')).status,409);
    assert.equal((await post(urls.b,'/api/athena/context',{query:'workshop'})).status,409);
  }
  if (paired) {
    await checkRoutes();
    assert.equal((await ready(await fetch(stable.a + 'api/trees/gtd'))).nodes[0].title, 'paired fixture');
  }
});
