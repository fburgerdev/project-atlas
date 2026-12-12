import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { envFor } from '../../atlas/runner.mjs';
import { validManifest, unitFile, installScript } from '../../atlas/deploy-script.mjs';
import { backup, prepare } from '../backup.mjs';
import { approval, acceptReplacement } from '../plans.mjs';

const app = fileURLToPath(new URL('../', import.meta.url));
test('Atlas discovers Talos and launches the packaged app with its actual local command', async t => {
  const manifest = JSON.parse(await fs.readFile(path.join(app, 'atlas.json')));
  const registry = JSON.parse(await fs.readFile(new URL('../../atlas/seed/registry.json', import.meta.url)));
  assert.equal(registry.apps.find(x => x.id === 'talos').path, 'apps/talos');
  assert.equal(validManifest(manifest), null);
  const pkg = { name: 'app-talos', repo: 'fburgerdev/project-atlas', path: 'apps/talos', workdir: 'project-atlas/apps/talos', manifest, port: manifest.port };
  assert.match(unitFile(pkg), /ExecStart=.*node server.mjs/);
  assert.throws(() => installScript(pkg), /Singleton apps require a standby recipe/);
  const executor = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ plans: [], path: req.url, owner: true }));
  });
  executor.listen(0, '127.0.0.1'); await once(executor, 'listening');
  t.after(() => executor.close());
  const hestia = 'http://127.0.0.1:' + executor.address().port;
  const probe = http.createServer();
  probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const [bin,...args] = manifest.local.start;
  assert.equal(bin, 'node');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'talos-launch-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true,maxRetries:5}));
  const child = spawn(process.execPath, args, { cwd: app, env: { ...process.env,
    ...envFor(manifest, { port }), TALOS_DATA:directory,TALOS_HESTIA_URL: hestia }, stdio: 'ignore' });
  t.after(() => child.kill());
  const url = 'http://127.0.0.1:' + port;
  let up;
  for (let i = 0; i < 80 && !up; i++) {
    up = await fetch(url + manifest.health).then(r => r.ok, () => false);
    if (!up) await new Promise(r => setTimeout(r, 50));
  }
  assert.ok(up);
  for (const route of ["/","/?view=app","/dashboard"]) {
    const page = await (await fetch(url + route)).text();
    assert.match(page, /aria-label="Build plans"/);
    assert.ok(page.includes('<script defer src="/packages/lib-ui/view-switch.js"></script>'));
  }
  assert.match(await (await fetch(url + '/inspector')).text(), /id="inspector"/);
  for (const asset of ['/app.js','/lib-ui/tokens.css','/style.css','/icon.svg'])
    assert.equal((await fetch(url + asset)).status, 200);
  assert.deepEqual((await (await fetch(url + '/api/talos/plans')).json()).plans, []);
  assert.equal((await fetch(url + '/api/talos/plans', { headers: { 'X-Forwarded-Host': 'other' } })).status, 403);
  assert.equal((await fetch(url + '/api/talos/plans/one/resume', { method:'POST', headers:{ Origin:'https://other.invalid', 'Content-Type':'application/json' }, body:'{}' })).status, 403);
  assert.equal((await fetch(url + '/conversation?thread=one', { redirect:'manual' })).headers.get('location'), hestia + '/?thread=one');
});

test('overlap discovered after planning changes effective order; replacement cannot introduce a cycle', () => {
  const plans = [];
  const draft = {repo:'o/r',title:'Shared',markdown:'exact',scopes:['packages'],proposed:[]};
  const a = approval(plans,draft,'source-a','approval-a');
  const b = approval(plans,{...draft,scopes:['packages/lib-ui']},'source-b','approval-b');
  assert.deepEqual(b.dependencies,[a.id]);
  assert.match(b.orderReason,/Overlapping/);
  const c = approval(plans,{...draft,scopes:['apps/talos']},'source-c','approval-c');
  assert.deepEqual(c.dependencies,[]);
  a.status = 'decision';
  assert.throws(() => approval(plans,{...draft,replaces:a.id,proposed:[b.id]},'x','bad'), /own dependent/);
  const replacement = approval(plans,{...draft,replaces:a.id},'x','new');
  acceptReplacement(plans,b,a.id);
  assert.deepEqual(b.dependencies,[replacement.id]);
});

test('offline bootstrap backup includes dirty and untracked bytes and custom worktree roots', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'talos-backup-'));
  t.after(() => fs.rm(temp,{recursive:true,force:true}));
  const data = path.join(temp,'data'), trees = path.join(temp,'trees'), dest = path.join(temp,'backup');
  await fs.mkdir(data); await fs.mkdir(trees);
  await fs.writeFile(path.join(data,'config.json'),JSON.stringify({worktreesDir:trees,remote:'http://retired-device'}));
  await fs.writeFile(path.join(trees,'uncommitted'),'original bytes');
  assert.throws(() => backup(data,path.join(data,'backup')), /outside/);
  prepare(data,dest,{retirePeer:true});
  assert.equal(JSON.parse(await fs.readFile(path.join(data,'config.json'))).remote,'');
  const manifest = JSON.parse(await fs.readFile(path.join(dest,'manifest.json')));
  const original = manifest.inventory.find(r => r.source === data);
  assert.equal(JSON.parse(await fs.readFile(path.join(dest, original.copy, 'config.json'))).remote, 'http://retired-device');
  const external = manifest.inventory.find(r => r.source === trees);
  assert.equal(await fs.readFile(path.join(dest,external.copy,'uncommitted'),'utf8'),'original bytes');
  assert.throws(() => backup(data,dest), /EEXIST/);
});
