import test from 'node:test';
import assert from 'node:assert/strict';
import { fork, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { launcherAction } from '../public/model.js';
import { identity } from '../workspace.mjs';

test('workspace reports configured and observed GitHub repositories separately', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'atlas-identity-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'git@github.com:example/actual.git']);
  const info = await identity({ root, app: root, appRepo: 'example/intended', data: null, echo: null });
  assert.deepEqual(info.repositories.App, { folder: root, configured: 'example/intended', origin: 'example/actual', mismatch: true });
  assert.equal(info.repositories['Mnemo Echo'].folder, null);
});

async function availablePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('two Atlas coordinators launch distinct Chronos calendars; copied URLs cannot open the other one', { timeout: 60000 }, async t => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'atlas-workspaces-'));
  const repo = fileURLToPath(new URL('../../../', import.meta.url));
  const instances = [];
  t.after(async () => {
    for (const { child, dir } of instances) {
      let pid;
      try { pid = JSON.parse(await readFile(path.join(dir, 'timers.json.pids'), 'utf8')).chronos; } catch {}
      if (child.exitCode === null && !child.signalCode) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
      if (Number.isInteger(pid)) try { process.kill(pid); } catch {}
    }
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  async function launch(name, run, appPort, copiedRegistry) {
    const dir = path.join(tmp, name);
    const appData = path.join(dir, 'apps', 'chronos');
    await mkdir(appData, { recursive: true });
    await writeFile(path.join(appData, 'entries.json'), JSON.stringify({ entries: [{ title: name }] }));
    await writeFile(path.join(dir, 'config.json'), JSON.stringify({ repo, run, workspace: { name, ports: { chronos: appPort } } }));
    if (copiedRegistry) await writeFile(path.join(dir, 'registry.json'), JSON.stringify(copiedRegistry));
    const child = fork(new URL('../server.mjs', import.meta.url), [], { windowsHide: true, silent: true, execArgv: [],
      env: { PATH: tmp, SystemRoot: process.env.SystemRoot || '', HOME: tmp, LOCALAPPDATA: tmp, ATLAS_PORT: '0', ATLAS_DATA: dir } });
    instances.push({ child, dir });
    child.stdout.resume();
    child.stderr.resume();
    const [ready] = await Promise.race([once(child, 'message'), once(child, 'exit').then(() => { throw Error('Atlas exited during startup'); })]);
    return 'http://127.0.0.1:' + ready.listening;
  }
  async function check(atlas, name) {
    const info = await (await fetch(atlas + '/api/workspace')).json();
    assert.equal(info.name, name);
    assert.equal(info.root, path.join(tmp, name));
    assert.deepEqual(Object.keys(info.repositories), ['App', 'Data', 'Mnemo Echo']);
    for (let i = 0; i < 80; i++) {
      const { registry, live } = await (await fetch(atlas + '/api/state?refresh=1')).json();
      const app = registry.apps.find(a => a.path === 'apps/chronos');
      const action = launcherAction(app, live);
      if (action.label !== 'Open') { await delay(100); continue; }
      const target = action.url;
      const open = await fetch(atlas + '/open?' + new URLSearchParams({ app: app.id, device: action.device }), { redirect: 'manual' });
      assert.equal(open.headers.get('location'), target);
      assert.equal((await (await fetch(atlas + '/api/discovery/chronos')).json()).url, target);
      assert.match(await (await fetch(target)).text(), new RegExp('<title>Chronos \\(' + name + '\\)</title>'));
      assert.equal((await (await fetch(target + 'manifest.webmanifest')).json()).name, 'Chronos (' + name + ')');
      assert.deepEqual((await (await fetch(target + 'api/entries')).json()).entries, [{ title: name }]);
      return { registry, target };
    }
    throw Error('Chronos unavailable in ' + name);
  }
  const firstPort = await availablePort();
  const a = await launch('Private', ['chronos'], firstPort);
  const first = await check(a, 'Private');
  const b = await launch('Oater', [], await availablePort(), first.registry);
  const state = await (await fetch(b + '/api/state')).json();
  const other = state.registry.apps.find(a => a.path === 'apps/chronos');
  assert.equal(launcherAction(other, state.live).label, 'Install');
  assert.equal((await fetch(b + '/api/discovery/chronos')).status, 404);
  assert.equal((await fetch(b + '/open?' + new URLSearchParams({ app: other.id, device: state.live.selfDevice }))).status, 409);
  const install = await fetch(b + '/api/install', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app: other.id, device: state.live.selfDevice }) });
  assert.equal(install.status, 202);
  const second = await check(b, 'Oater');
  assert.notEqual(first.target, second.target);
  const misplaced = second.registry.apps.find(a => a.id === other.id).installs[0];
  misplaced.url = first.target;
  assert.equal((await fetch(b + '/api/registry', { method: 'PUT', body: JSON.stringify(second.registry) })).status, 200);
  const wrongTarget = await fetch(b + '/open?' + new URLSearchParams({ app: other.id, device: misplaced.device }), { redirect: 'manual' });
  assert.equal(wrongTarget.status, 409);
  assert.equal((await fetch(b + '/api/discovery/chronos')).status, 404);
});
