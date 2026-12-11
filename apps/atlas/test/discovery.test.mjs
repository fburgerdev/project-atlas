import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, symlink, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('one laptop coordinator; isolated reader keeps routes across an offline restart and follows a move', { timeout: 30000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atlas-discovery-'));
  const git = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['git'],
    { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)[0];
  if (process.platform !== 'win32') await symlink(git, path.join(root, 'git'));
  const dataHome = path.join(root, 'data.git');
  execFileSync(git, ['init', '--bare', '--initial-branch=main', dataHome], { windowsHide: true });
  const children = new Set(), publishers = [];
  async function stop(child) {
    if (!children.delete(child) || child.exitCode !== null || child.signalCode) return;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }
  t.after(async () => {
    await Promise.all([...children].map(stop));
    for (const server of publishers) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  async function launch(script, data, port, upstream) {
    const child = fork(new URL('../' + script, import.meta.url), [], {
      silent: true, windowsHide: true, execArgv: [],
      env: { SystemRoot: process.env.SystemRoot || '', PATH: process.platform === 'win32' ? path.dirname(git) : root, HOME: root, LOCALAPPDATA: root,
        ...(script === 'server.mjs' && { ATLAS_DATA_HOME: dataHome }),
        ATLAS_DATA: data, ATLAS_PORT: String(port), ATLAS_COORDINATOR: upstream || '' },
    });
    children.add(child);
    child.stdout.resume();
    child.stderr.resume();
    const [message] = await Promise.race([
      once(child, 'message'), once(child, 'exit').then(([code]) => { throw new Error('startup exited: ' + code); }),
    ]);
    return { child, port: message.listening, url: 'http://127.0.0.1:' + message.listening };
  }
  async function publish(label) {
    const server = http.createServer((req, res) => res.end(label));
    publishers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port + '/';
  }
  const data = path.join(root, 'coordinator'), cache = path.join(root, 'reader');
  await mkdir(data);
  const registry = url => ({ connections: [], places: [], apps: [{ id: 'legacy', name: 'Publisher', path: 'apps/publisher',
    installs: [{ device: 'other', url: 'http://127.0.0.1:1/' }, { device: os.hostname().toLowerCase(), url }] }] });
  const first = await publish('first');
  await writeFile(path.join(data, 'registry.json'), JSON.stringify(registry(first)));
  let coordinator = await launch('server.mjs', data, 0);
  let reader = await launch('discovery-reader.mjs', cache, 0, coordinator.url);
  async function check(url, label, cached) {
    const lookup = await fetch(reader.url + '/api/discovery/publisher');
    assert.equal(lookup.status, 200);
    assert.deepEqual(await lookup.json(), { name: 'publisher', url, cached });
    assert.equal(await (await fetch(url)).text(), label);
  }
  await check(first, 'first', false);
  await stop(coordinator.child);
  await stop(reader.child);
  reader = await launch('discovery-reader.mjs', cache, 0, coordinator.url);
  await check(first, 'first', true);
  coordinator = await launch('server.mjs', data, coordinator.port);
  const second = await publish('second');
  const result = await fetch(coordinator.url + '/api/registry', { method: 'PUT', body: JSON.stringify(registry(second)) });
  assert.equal(result.status, 200, await result.text());
  await check(second, 'second', false);
  assert.equal((await fetch(reader.url + '/api/discovery/absent')).status, 404);
});
