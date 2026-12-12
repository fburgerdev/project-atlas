import test from 'node:test';
import { directorServiceFixture } from './fixtures/director-service.mjs';
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import fs from 'node:fs/promises';
import { once } from 'node:events';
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
  ? 'paired Atlas servers move the director and Athena independently and retain stable app URLs'
  : 'two Atlas HTTP servers preflight both devices and hand Athena there and back through the card API', { timeout: 180000 }, async t => {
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
  execFileSync(git, ['init', '-q', '--bare', remote], { windowsHide: true });
  const bin = path.join(root, 'bin');
  await fs.mkdir(bin);
  if (process.platform !== 'win32') await fs.symlink(git, path.join(bin, 'git'));
  const trust = randomBytes(32).toString('hex');
  const urls = { a: 'http://127.0.0.1:' + await port(), b: 'http://127.0.0.1:' + await port() };
  const services = { a: await port(), b: await port() };
  const homeRepo = path.join(root, 'home.git');
  if (paired) {
    const seed = path.join(root, 'seed');
    const run = (...args) => execFileSync(git, args, { windowsHide: true, stdio: 'pipe' });
    run('init', '--bare', '-b', 'main', homeRepo);
    run('init', '-b', 'main', seed);
    run('-C', seed, '-c', 'user.name=Atlas', '-c', 'user.email=a@example.test', 'commit', '--allow-empty', '-m', 'seed');
    run('-C', seed, 'push', homeRepo, 'HEAD:main');
  }
  const boot = {};
  for (const id of ['a','b']) {
    const peer = id === 'a' ? 'b' : 'a', dir = path.join(root, id);
    const repo = path.join(dir, 'code');
    for (const rel of ['apps/athena', 'apps/hermes/lib/classify.mjs', 'packages/lib-ui'])
      await fs.cp(path.join(rootDir, rel), path.join(repo, rel), { recursive: true });
    const mf = path.join(repo, 'apps/athena/atlas.json');
    const manifest = JSON.parse(await fs.readFile(mf));
    manifest.port = services[id];
    manifest.env = { ...manifest.env, HERMES_URL: 'http://127.0.0.1:1', HESTIA_URL: 'http://127.0.0.1:1', MNEMO_URL: 'http://127.0.0.1:1' };
    await fs.writeFile(mf, JSON.stringify(manifest));
    if (!paired) await fs.writeFile(path.join(dir,'fixture-serve.json'),JSON.stringify({TCP:{443:{HTTPS:true}},Web:{}}));
    await fs.writeFile(path.join(dir, 'registry.json'), JSON.stringify({ apps: [
      { id: 'legacy', name: 'Athena', path: 'apps/athena', requires: ['test-key'], installs: [] }
    ], connections: [], places: [] }));
    await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ repo, run: id === 'a' ? ['athena'] : [],
      handoverRepo: remote, handoverDevice: id,
      ...(paired && { dataHome: homeRepo, director: { device: id, initialDirector: 'a', peers: [peer], appOwners: { athena: 'a' } } }),
      handoverPeers: { [peer]: { url: urls[peer], tokenEnv: 'ATLAS_HANDOVER_PAIR', ...(paired && {services: { athena: 'http://127.0.0.1:' + services[peer] + '/' }}) } },
    }));
    const service = paired ? await directorServiceFixture(dir) : {env:{}};
    const childPath = process.platform === 'win32' ? path.dirname(git)
      : [path.join(dir, 'service-bin'), bin].join(path.delimiter);
    boot[id] = async () => {
      const child = fork(new URL('../server.mjs', import.meta.url), [], { windowsHide: true, silent: true,
        execArgv: paired ? [] : ['--import',new URL('./fixtures/setup-transport.mjs',import.meta.url).href],
        env: { SystemRoot: process.env.SystemRoot || '', ...service.env, PATH: childPath,
          HOME: dir, LOCALAPPDATA: dir, ATLAS_DATA: dir, ATLAS_PORT: new URL(urls[id]).port, ATLAS_HANDOVER_PAIR: trust,
          ATLAS_FIXTURE_REAL_GIT:'1',SELF:id,OTHER:peer,OTHER_DATA:path.join(root,peer),
          ATLAS_CONNECTIONS_DIR: path.join(dir, 'connections'), ATLAS_AGE: age, ATLAS_AGE_KEYGEN: keygen, ATLAS_AGE_IDENTITY: key } });
      children.push(child); child.stdout.resume(); child.stderr.resume();
      await Promise.race([once(child, 'message'), once(child, 'exit').then(() => { throw new Error('Atlas exited at startup'); })]);
    };
    await boot[id]();
  }
  const state = id => fetch(urls[id] + '/api/handovers').then(r => r.json());
  for (let i = 0; i < 200 && !(await state('a')).eligible.includes('athena'); i++) await delay(50);
  assert.ok((await state('a')).eligible.includes('athena'));
  assert.ok(!JSON.stringify(await state('a')).includes(trust));
  const move = body => post(urls.a, '/api/handovers/move', body, { Origin: urls.a });
  const body = { app: 'athena', target: 'b' };
  const spoof = await post(urls.b, '/api/handovers/peer/prepare', {}, { 'X-Atlas-Device': 'a' });
  assert.equal(spoof.status, 403);
  const inventory = '/api/handovers/peer/instances';
  assert.equal((await post(urls.a, inventory, {}, { 'X-Atlas-Device': 'b' })).status, 403);
  const dashboard = await (await fetch(urls.b + '/api/state?refresh=1')).json();
  const remoteApp = dashboard.live.runningInstances.find(row => row.key === 'legacy@a');
  assert.equal(remoteApp?.status, 'running');
  assert.equal(remoteApp.openUrl, null);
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
  const occupied = net.createServer().listen(services.b,'127.0.0.1');
  await once(occupied,'listening');
  try {
    const refused = await move({...body,retry});
    assert.equal(refused.status,409);
    assert.match((await refused.json()).error,/port is held/);
    assert.equal((await state('a')).records.athena.phase,'checking');
    assert.equal((await fetch('http://127.0.0.1:'+services.a+'/api/health')).status,200);
  } finally { await new Promise(resolve => occupied.close(resolve)); }
  const stable = Object.fromEntries(Object.entries(urls).map(([id, url]) => [id, url + '/api/apps/athena/']));
  const ready = async response => { assert.equal(response.status, 200, await response.clone().text()); return response.json(); };
  async function checkRoutes() {
    for (const id of ['a','b']) {
      assert.equal((await ready(await fetch(urls[id] + '/api/discovery/athena'))).url, stable[id]);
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
  const moved = await move({ ...body, retry });
  assert.equal(moved.status, 200, await moved.text());
  const lookup = await (await fetch(urls.a + '/api/discovery/athena')).json();
  assert.equal(lookup.url, paired ? stable.a : 'https://b.test.ts.net:8443/');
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
    assert.equal((await ready(await fetch(urls.a + '/api/director'))).active,false);
    await assert.rejects(fetch('http://127.0.0.1:' + services.a + '/api/health'));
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
  const returned = await move({ app: 'athena', bringBack: retry });
  assert.equal(returned.status, 200, await returned.text());
  assert.equal((await state('a')).records.athena.phase, 'here');
  assert.equal((await state('b')).records.athena.phase, 'away');
  if (paired) {
    await checkRoutes();
    assert.equal((await ready(await fetch(stable.a + 'api/trees/gtd'))).nodes[0].title, 'paired fixture');
  }
});
