import test from 'node:test';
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

test('two Atlas HTTP servers preflight both devices and hand Athena there and back through the card API', { timeout: 90000 }, async t => {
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
  for (const id of ['a','b']) {
    const peer = id === 'a' ? 'b' : 'a', dir = path.join(root, id);
    const repo = path.join(dir, 'code');
    for (const rel of ['apps/athena', 'apps/hermes/lib/classify.mjs', 'packages/lib-ui/tokens.css'])
      await fs.cp(path.join(rootDir, rel), path.join(repo, rel), { recursive: true });
    const mf = path.join(repo, 'apps/athena/atlas.json');
    const manifest = JSON.parse(await fs.readFile(mf));
    manifest.port = services[id];
    manifest.env = { ...manifest.env, HERMES_URL: 'http://127.0.0.1:1', HESTIA_URL: 'http://127.0.0.1:1', MNEMO_URL: 'http://127.0.0.1:1' };
    await fs.writeFile(mf, JSON.stringify(manifest));
    await fs.writeFile(path.join(dir, 'registry.json'), JSON.stringify({ apps: [
      { id: 'legacy', name: 'Athena', path: 'apps/athena', requires: ['test-key'], installs: [] }
    ], connections: [], places: [] }));
    await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ repo, run: id === 'a' ? ['athena'] : [],
      handoverRepo: remote, handoverDevice: id,
      handoverPeers: { [peer]: { url: urls[peer], tokenEnv: 'ATLAS_HANDOVER_PAIR', services: { athena: 'http://127.0.0.1:' + services[peer] + '/' } } },
    }));
    const child = fork(new URL('../server.mjs', import.meta.url), [], { windowsHide: true, silent: true, execArgv: [],
      env: { SystemRoot: process.env.SystemRoot || '', PATH: process.platform === 'win32' ? path.dirname(git) : bin,
        HOME: dir, LOCALAPPDATA: dir, ATLAS_DATA: dir, ATLAS_PORT: new URL(urls[id]).port, ATLAS_HANDOVER_PAIR: trust,
        ATLAS_CONNECTIONS_DIR: path.join(dir, 'connections'), ATLAS_AGE: age, ATLAS_AGE_KEYGEN: keygen, ATLAS_AGE_IDENTITY: key } });
    children.push(child); child.stdout.resume(); child.stderr.resume();
    await Promise.race([once(child, 'message'), once(child, 'exit').then(() => { throw new Error('Atlas exited at startup'); })]);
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
  const moved = await move({ ...body, retry });
  assert.equal(moved.status, 200, await moved.text());
  const lookup = await (await fetch(urls.a + '/api/discovery/athena')).json();
  assert.equal(lookup.url, 'http://127.0.0.1:' + services.b + '/');
  const returned = await move({ app: 'athena', bringBack: retry });
  assert.equal(returned.status, 200, await returned.text());
  assert.equal((await state('a')).records.athena.phase, 'here');
  assert.equal((await state('b')).records.athena.phase, 'away');
});
