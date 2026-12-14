import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { envFor, touched, dueTimers, fill, createRunner } from '../runner.mjs';

const g = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

test('an app gets its port, its data folder and its own lines', () => {
  const env = envFor({ port: 4720, env: { HERMES_PORT: '{port}' }, local: { dataEnv: 'CHRONOS_DATA', env: { IDX: '{brain}/Core/x.md' } } },
    { port: 4720, data: '/d/chronos', brain: '/b', repo: '/r' });
  assert.equal(env.PORT, '4720');
  assert.equal(env.HOST, '127.0.0.1');
  assert.equal(env.CHRONOS_DATA, '/d/chronos');
  assert.equal(env.ATLAS_APP_DATA, '/d/chronos');
  assert.equal(env.HERMES_PORT, '4720');
  assert.equal(env.IDX, '/b/Core/x.md');
  assert.equal(fill('{repo}/{nope}', { repo: 'R' }), 'R/{nope}');
});

test('only the apps whose folder changed are restarted', () => {
  assert.deepEqual(touched(['apps/lyra/server/index.js', 'apps/atlas/x', 'README.md', 'apps/chronosx/y'], ['chronos', 'lyra', 'hermes']), ['lyra']);
});

test('a daily timer runs once a day, also when the machine was off at its hour', () => {
  const t = [{ id: 'lyra:/api/daily', at: '06:00' }, { id: 'lyra:/api/plays', everyMin: 60 }];
  const at = (h, m = 0) => new Date(2026, 11, 7, h, m);
  assert.deepEqual(dueTimers(t, {}, at(5, 59)).map((x) => x.id), ['lyra:/api/plays']);
  assert.deepEqual(dueTimers(t, { 'lyra:/api/plays': at(8, 30).toISOString() }, at(9, 12)).map((x) => x.id), ['lyra:/api/daily']);
  assert.deepEqual(dueTimers(t, { 'lyra:/api/daily': '2026-12-07', 'lyra:/api/plays': at(9).toISOString() }, at(9, 30)), []);
  assert.deepEqual(dueTimers(t, { 'lyra:/api/daily': '2026-12-06', 'lyra:/api/plays': at(9).toISOString() }, at(10, 1)).map((x) => x.id), ['lyra:/api/daily', 'lyra:/api/plays']);
});

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 150)); } return false; };

test('runs an app from the repo, restarts it after a crash, and deploys only what changed', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'atlas-run-'));
  const bare = path.join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const work = path.join(root, 'work');
  execFileSync('git', ['clone', '-q', bare, work]);
  const port = await freePort();
  const app = (dir, text) => {
    mkdirSync(path.join(dir, 'apps', 'demo'), { recursive: true });
    writeFileSync(path.join(dir, 'apps', 'demo', 'package.json'), '{"name":"demo","type":"module"}');
    writeFileSync(path.join(dir, 'apps', 'demo', 'atlas.json'), JSON.stringify({ atlas: 1, name: 'Demo', port, health: '/h', local: { start: ['node', 'server.mjs'], dataEnv: 'DEMO_DATA' } }));
    writeFileSync(path.join(dir, 'apps', 'demo', 'server.mjs'), `import http from 'node:http'; import fs from 'node:fs';
      fs.writeFileSync(process.env.DEMO_DATA + '/started', ${JSON.stringify(text)});
      http.createServer((q, s) => { if (q.url === '/crash') process.exit(3); s.end(${JSON.stringify(text)}); }).listen(Number(process.env.PORT), process.env.HOST);`);
  };
  app(work, 'v1');
  mkdirSync(path.join(work, 'apps', 'other'), { recursive: true });
  writeFileSync(path.join(work, 'apps', 'other', 'x.txt'), '1');
  g(work, 'add', '.'); g(work, 'commit', '-q', '-m', 'v1'); g(work, 'push', '-q', 'origin', 'HEAD:main');
  const repo = path.join(root, 'clone');
  execFileSync('git', ['clone', '-q', bare, repo]);
  const data = path.join(root, 'data');
  let selfChanged = 0;
  const boot = () => createRunner({ repo, names: ['demo'], brain: '/b', dataFor: (n) => { mkdirSync(path.join(data, n), { recursive: true }); return path.join(data, n); },
    logDir: path.join(root, 'logs'), stateFile: path.join(root, 'timers.json'), onSelfChanged: () => selfChanged++ });
  let runner = boot();
  await runner.init();
  const get = (p) => fetch(`http://127.0.0.1:${port}${p}`).then((r) => r.text(), () => null);
  try {
    assert.ok(await waitFor(async () => (await get('/')) === 'v1'));
    assert.equal(readFileSync(path.join(data, 'demo', 'started'), 'utf8'), 'v1');
    assert.equal(await runner.health('demo'), true);

    // A crash: started again by itself.
    await get('/crash');
    assert.ok(await waitFor(async () => (await get('/')) === 'v1', 15000));

    // A change to another folder: nothing restarts.
    assert.equal(await runner.deploy(), 'current');
    writeFileSync(path.join(work, 'apps', 'other', 'x.txt'), '2');
    g(work, 'commit', '-qam', 'other'); g(work, 'push', '-q', 'origin', 'HEAD:main');
    const pid = runner.list()[0].pid;
    assert.equal(await runner.deploy(), 'deployed');
    assert.equal(runner.list()[0].pid, pid);

    // An app-only release still restarts its worker in place.
    app(work, 'v1.5');
    g(work, 'commit', '-qam', 'app'); g(work, 'push', '-q', 'origin', 'HEAD:main');
    const pending = runner.deploy();
    assert.equal(runner.deploy(), pending);
    assert.equal(await pending, 'deployed');
    assert.ok(await waitFor(async () => (await get('/')) === 'v1.5'));
    const before = runner.list()[0].pid;

    // A changed transitive shared import alone also invalidates the worker.
    const demo = path.join(work,'apps','demo','server.mjs');
    const helper = path.join(work,'apps','external.mjs');
    writeFileSync(helper,"export default 'external-1'");
    writeFileSync(path.join(work,'apps','bridge.mjs'),"export {default} from './external.mjs'");
    writeFileSync(demo,"import result from '../bridge.mjs';"+readFileSync(demo,'utf8').replace('s.end("v1.5")','s.end(result)'));
    g(work,'add','.');
    g(work,'commit','-qm','consume shared code'); g(work,'push','-q','origin','HEAD:main');
    await runner.deploy();
    assert.ok(await waitFor(async () => (await get('/')) === 'external-1'));
    writeFileSync(helper,"export default 'external-2'");
    g(work,'commit','-qam','update dependency'); g(work,'push','-q','origin','HEAD:main');
    await runner.deploy();
    assert.ok(await waitFor(async () => (await get('/')) === 'external-2'));
    const live = runner.list()[0].pid;
    assert.notEqual(before,live);

    // When Atlas changes the launcher supplies the new worker exactly once.
    app(work, 'v2');
    mkdirSync(path.join(work, 'apps', 'atlas'), { recursive: true });
    writeFileSync(path.join(work, 'apps', 'atlas', 'y.txt'), '1');
    g(work, 'add', '.'); g(work, 'commit', '-q', '-m', 'v2'); g(work, 'push', '-q', 'origin', 'HEAD:main');
    assert.equal(await runner.deploy(), 'deployed');
    assert.equal(runner.list()[0].pid,live);
    await runner.stopAll();
    runner = boot();
    await runner.init();
    assert.ok(await waitFor(async () => (await get('/')) === 'v2'));
    assert.equal(selfChanged, 1);
    assert.ok(existsSync(path.join(root, 'timers.json.pids')));

    // Another program (Hestia) pulls the clone first: the app and Atlas still take the new code.
    app(work, 'v3');
    writeFileSync(path.join(work, 'apps', 'atlas', 'y.txt'), '2');
    g(work, 'add', '.'); g(work, 'commit', '-q', '-m', 'v3'); g(work, 'push', '-q', 'origin', 'HEAD:main');
    g(repo, 'pull', '-q', '--ff-only');
    assert.equal(await runner.deploy(), 'deployed');
    assert.equal(await get('/'),'v2');
    await runner.stopAll();
    runner = boot();
    await runner.init();
    assert.ok(await waitFor(async () => (await get('/')) === 'v3'));
    assert.equal(selfChanged, 2, 'Atlas runs older code than apps/atlas in the clone, though it did not pull it');
  } finally {
    await runner.stopAll();
  }
  assert.equal(await get('/'), null);
});

test('an app installed from Atlas starts and joins the run list; removing it stops it', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'atlas-add-'));
  const repo = path.join(root, 'repo');
  const port = await freePort();
  mkdirSync(path.join(repo, 'apps', 'demo'), { recursive: true });
  writeFileSync(path.join(repo, 'apps', 'demo', 'package.json'), '{"name":"demo","type":"module"}');
  writeFileSync(path.join(repo, 'apps', 'demo', 'atlas.json'), JSON.stringify({ atlas: 1, name: 'Demo', port, health: '/', local: { start: ['node', 'server.mjs'] } }));
  writeFileSync(path.join(repo, 'apps', 'demo', 'server.mjs'), `import http from 'node:http'; http.createServer((q, s) => s.end('hi')).listen(Number(process.env.PORT), process.env.HOST);`);
  const names = [];
  const runner = createRunner({ repo, names, brain: '/b', dataFor: (n) => { mkdirSync(path.join(root, 'data', n), { recursive: true }); return path.join(root, 'data', n); },
    logDir: path.join(root, 'logs'), stateFile: path.join(root, 'timers.json') });
  await runner.init();
  const get = () => fetch(`http://127.0.0.1:${port}/`).then((r) => r.text(), () => null);
  try {
    await runner.add('demo');
    assert.deepEqual(runner.names(), ['demo']);
    assert.ok(await waitFor(async () => (await get()) === 'hi'));
    await assert.rejects(runner.add('nope'));
    await runner.remove('demo');
    assert.deepEqual(runner.names(), []);
    assert.equal(runner.has('demo'), false);
    assert.ok(await waitFor(async () => (await get()) === null));
  } finally { await runner.stopAll(); }
});

test('the brain: "mnemo" is apps/mnemo in the data home; without a setting, the old clone', async () => {
  const { resolveBrain } = await import('../runner.mjs');
  const home = path.join('D', 'atlas', 'data-project-atlas');
  const fallback = path.join('L', 'app-ai', 'brain');
  const mnemo = resolveBrain({ config: 'mnemo', homeDir: home, fallback });
  assert.deepEqual(mnemo, { dir: path.join(home, 'apps', 'mnemo'), set: true, mnemo: true });
  assert.equal(resolveBrain({ env: 'MNEMO', config: '/x', homeDir: home, fallback }).dir, path.join(home, 'apps', 'mnemo'), 'ATLAS_BRAIN wins over config');
  assert.deepEqual(resolveBrain({ homeDir: home, fallback }), { dir: fallback, set: false, mnemo: false });
  assert.equal(resolveBrain({ config: '/b', homeDir: home, fallback }).dir, '/b');
  assert.equal(resolveBrain({ config: 'mnemo', homeDir: '', fallback }).dir, '', 'mnemo without a data home: no brain rather than the old clone');
  // Every app that reads the brain gets the resolved path through its atlas.json.
  const read = (a) => JSON.parse(readFileSync(new URL(`../../${a}/atlas.json`, import.meta.url), 'utf8'));
  const data = (a) => path.join(home, 'apps', a);
  assert.equal(envFor(read('hermes'), { port: 4950, data: data('hermes'), brain: mnemo.dir, repo: '/r' }).HERMES_BRAIN, mnemo.dir);
  assert.equal(envFor(read('mnemo'), { port: 4730, data: data('mnemo'), brain: mnemo.dir, repo: '/r' }).MNEMO_VAULT, mnemo.dir);
  assert.equal(envFor(read('chronos'), { port: 4720, data: data('chronos'), brain: mnemo.dir, repo: '/r' }).CHRONOS_PROJECTS_INDEX,
    `${mnemo.dir}/Core/Projects/Projects Index.md`);
});

test('a command that cannot spawn never leaves a phantom running process', async t => {
  const repo = mkdtempSync(path.join(tmpdir(),'atlas-missing-'));
  const dir = path.join(repo,'apps','missing');
  mkdirSync(dir,{recursive:true});
  writeFileSync(path.join(dir,'package.json'),'{}');
  writeFileSync(path.join(dir,'atlas.json'),JSON.stringify({port:await freePort(),local:{start:[path.join(dir,'missing-program')]}}));
  const runner = createRunner({repo,names:['missing'],dataFor:()=>dir,logDir:repo,stateFile:path.join(repo,'state')});
  t.after(()=>runner.stopAll());
  await runner.init();
  assert.ok(await waitFor(()=>runner.list()[0].state === 'broken'));
  assert.equal(runner.list()[0].pid,null);
  assert.match(runner.list()[0].error,/ENOENT/);
});

test('a failed same-owner deploy retries after the previous worker exits', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'atlas-deploy-'));
  const work = path.join(root,'origin');
  const repo = path.join(root,'clone');
  const dir = path.join(work,'apps','hermes');
  mkdirSync(dir,{recursive:true});
  g(work,'init','-q','-b','main');
  writeFileSync(path.join(dir,'package.json'),'{}');
  writeFileSync(path.join(dir,'atlas.json'), JSON.stringify({name:'Hermes',port:await freePort(),
    local:{start:['node','server.mjs']},transfer:{lifecycle:'http-ipc-v1'}}));
  const app = path.join(dir,'server.mjs');
  writeFileSync(app,"process.on('message',()=>process.exit(1));process.send({atlas:'ready'});");
  g(work,'add','.');
  g(work,'commit','-qm','initial');
  g(root,'clone','-q',work,repo);
  const runner = createRunner({repo,names:['hermes'],dataFor:()=>root,brain:root,
    logDir:root,stateFile:path.join(root,'timers.json')});
  t.after(()=>runner.stopAll());
  await runner.init();
  assert.ok(await waitFor(()=>runner.list()[0].revision));
  writeFileSync(app,"process.on('message',()=>process.send({atlas:'drained'},()=>process.disconnect()));process.send({atlas:'ready'});");
  g(work,'commit','-qam','updated');
  await assert.rejects(runner.deploy(), /clean drain receipt/);
  assert.match(runner.status.deploy.error,/restart hermes/);
  assert.equal(runner.list()[0].pid,null);
  assert.equal(await runner.deploy(),'deployed');
  assert.ok(await waitFor(()=>runner.list()[0].revision===g(work,'rev-parse','HEAD')));
  assert.equal(runner.status.deploy.error,null);
});

test('a configured app branch updates independently and never falls back to main',async t=>{
  const {appBranch}=await import('../app-branch.mjs');
  for(const name of ['HEAD','-d','refs/heads/dev','bad..name','dev:path','dev.lock']) assert.throws(()=>appBranch(name));
  const root=mkdtempSync(path.join(tmpdir(),'atlas-branch-'));
  const repo=path.join(root,'repo');
  g(root,'init','-q','-b','main');
  g(root,'commit','-qm','base','--allow-empty');
  g(root,'switch','-qc','release/dev');
  g(root,'clone','-q',root,repo);
  const runner=createRunner({repo,names:[],branch:'release/dev',stateFile:path.join(root,'timers.json')});
  g(root,'commit','-qm','dev','--allow-empty');
  await runner.deploy();
  assert.equal(g(repo,'rev-parse','HEAD'),g(root,'rev-parse','HEAD'));
  g(root,'switch','-q','main');
  g(root,'branch','-D','release/dev');
  assert.equal(await runner.deploy(),'offline');
  assert.equal(g(repo,'log','-1','--format=%s'),'dev');
});
