import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { browserRequest } from '../server/odysseus.js';
import control from '../../odysseus/src/main/hestia-control.js';
import { browserLinks } from '../public/browser-links.js';

for (const installed of [true, false]) {
  const action = installed ? 'Odysseus cold start' : 'system browser fallback';
  test('duplicate --open waits for ' + action, { skip: process.platform !== 'win32' }, async t => {
    const data = await fs.mkdtemp(path.join(os.tmpdir(), 'hestia-launch-'));
    t.after(() => fs.rm(data, { force: true, recursive: true, maxRetries: 20, retryDelay: 100 }));
    const occupied = net.createServer();
    await new Promise(resolve => occupied.listen(0, '127.0.0.1', resolve));
    t.after(() => occupied.close());
    const port = occupied.address().port;
    if (installed) {
      const bin = path.join(data, 'Programs', 'app-browser');
      await fs.mkdir(bin, { recursive: true });
      await fs.copyFile(process.execPath, path.join(bin, 'Odysseus.exe'));
    }
    const fixture = fileURLToPath(new URL('./fixtures/inbox-launch.cjs', import.meta.url));
    const index = fileURLToPath(new URL('../server/index.js', import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [index, '--open'], {
      env: {
        ...process.env, USERPROFILE: data, LOCALAPPDATA: data, INBOX_LAUNCH_FIXTURE: data,
        APP_AI_PORT: String(port), APP_AI_FAKE: '1', APP_AI_DATA: path.join(data, 'hestia'),
        APP_AI_DATA_REPO: '', NODE_OPTIONS: '--require="' + fixture.split(path.sep).join('/') + '"',
      },
      windowsHide: true, timeout: 90000,
    });
    assert.match(stdout, /already running/);
    if (installed) {
      assert.equal(await fs.readFile(path.join(data, 'opened'), 'utf8'), `http://localhost:${port}/`);
      assert.equal(await fs.stat(path.join(data, 'fallback')).catch(() => null), null);
    } else {
      const args = JSON.parse(await fs.readFile(path.join(data, 'fallback'), 'utf8'));
      assert.deepEqual(args, ['/c', 'start', '', `http://localhost:${port}`]);
    }
  });
}

test('external desktop link clicks go to Home while downloads, internal links and remote clicks keep their normal action', () => {
  const opened = [];
  const handlers = url => browserLinks({ page: new URL(url), openHome: async target => opened.push(target) });
  const local = handlers('http://localhost:4111');
  function click(ui, href, download = false, button = 0) {
    let prevented = false;
    const anchor = { getAttribute: () => href, hasAttribute: () => download };
    ui.click({ button, target: { closest: () => anchor }, preventDefault: () => { prevented = true; } });
    return prevented;
  }
  assert.ok(click(local, 'https://example.org/', false, 1));
  assert.equal(click(local, '/api/upload'), false);
  assert.equal(click(local, 'https://example.org/file', true), false);
  assert.equal(click(local, 'mailto:contact@example.org'), false);
  assert.equal(click(handlers('https://phone.example'), 'https://example.org/'), false);
  assert.deepEqual(opened, ['https://example.org/']);
});

test('Home opens separately and returning a tab cancels its pending navigation and expires its handle', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-'));
  let owned = true, started, stopLoad;
  const loading = new Promise(resolve => { started = resolve; });
  const contents = {
    isDestroyed: () => false,
    getURL: () => 'https://example.org/private?session=test',
    loadURL: () => new Promise((resolve, reject) => {
      stopLoad = () => reject(Error('aborted'));
      started();
    }),
    stop: () => stopLoad(),
  };
  const home = [];
  const server = control.startHestiaControl({
    directory, openHome: url => home.push(url), listTabIds: () => ['owned', 'other'],
    contentsFor: id => owned && id === 'owned' ? contents : null,
  });
  t.after(async () => { server.close(); await fs.rm(directory, { force: true, recursive: true }); });
  const send = cmd => browserRequest(cmd, directory);
  const endpoint = path.join(directory, 'hestia-endpoint');
  for (let i = 0; i < 100 && !await fs.stat(endpoint).catch(() => null); i++) await delay(10);
  await send({ action: 'open-home', url: 'https://example.org/' });
  assert.deepEqual(home, ['https://example.org/']);
  await assert.rejects(send({ action: 'open-home', url: 'file:///local' }));
  await assert.rejects(send({ action: 'open-home', url: 'https://user:pass@example.org/' }));
  const { tabs } = await send({ action: 'list' });
  assert.deepEqual(tabs, [{ handle: tabs[0].handle, origin: 'https://example.org' }]);
  const nav = { action: 'navigate', url: 'https://example.org/next', handle: tabs[0].handle };
  owned = false;
  await assert.rejects(send(nav));
  owned = true;
  nav.handle = (await send({ action: 'list' })).tabs[0].handle;
  const pending = assert.rejects(send(nav));
  await loading;
  owned = false;
  server.revoke('owned');
  await pending;
  owned = true;
  const renewed = (await send({ action: 'list' })).tabs[0].handle;
  assert.notEqual(renewed, nav.handle);
  await assert.rejects(send(nav));
  contents.loadURL = async url => assert.equal(url, nav.url);
  assert.deepEqual(await send({ ...nav, handle: renewed }), { navigated: true });
});
