import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

for (const fresh of [false, true]) {
  test('catalog startup with ' + (fresh ? 'a fresh registry' : 'an existing registry and a later app'), { timeout: 30000 }, async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'atlas-apps-'));
    const data = path.join(root, 'data');
    const registryFile = path.join(data, 'registry.json');
    const registry = async () => JSON.parse(await readFile(registryFile, 'utf8'));
    await mkdir(data);
    async function manifest(slug, value) {
      const dir = path.join(root, 'apps', slug);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'atlas.json'), value);
    }
    const app = JSON.stringify({ atlas: 1, name: 'New app', about: 'Description', port: 4567, local: { start: ['node', 'server.mjs'] } });
    await manifest('new-app', app);
    await manifest('broken', '{');
    await manifest('odysseus', app);
    const alias = { id: 'browser', repo: 'fburgerdev/project-atlas', path: 'apps/odysseus',
      name: 'Personal name', installs: [{ device: 'elsewhere' }], requires: ['music'] };
    const legacy = { id: 'existing', name: 'Existing', repo: alias.repo, installs: [{ device: 'elsewhere' }] };
    const unrelated = { id: 'taken', name: 'External app', repo: 'another/repo' };
    if (!fresh) {
      await manifest('existing', app);
      await manifest('taken', app);
      await writeFile(registryFile, JSON.stringify({ apps: [alias, legacy, unrelated], places: ['custom'], connections: [] }));
    }
    const child = fork(new URL('../server.mjs', import.meta.url), [], { silent: true, execArgv: [], windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot || '', PATH: root, HOME: root, LOCALAPPDATA: root,
        ATLAS_DATA: data, ATLAS_PORT: '0', ATLAS_PROJECT_REPO: root } });
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const stopped = once(child, 'exit');
        child.kill('SIGKILL');
        await stopped;
      }
      await rm(root, { recursive: true, force: true });
    });
    child.stdout.resume();
    child.stderr.resume();
    const [{ listening }] = await once(child, 'message');
    const base = 'http://127.0.0.1:' + listening;
    const initial = await registry();
    const row = initial.apps.find(a => a.id === 'new-app');
    assert.deepEqual(row, { id: 'new-app', name: 'New app', about: 'Description', path: 'apps/new-app',
      repo: 'fburgerdev/project-atlas', requires: [], optional: [], installs: [] });
    assert.equal(initial.apps.some(a => a.id === 'broken'), false);
    assert.equal(initial.apps.filter(a => a.path === alias.path).length, 1);
    if (fresh) return;
    assert.deepEqual(initial.apps[0], alias);
    assert.deepEqual(initial.apps[1], { ...legacy, path: 'apps/existing' });
    assert.deepEqual(initial.apps[2], unrelated);
    assert.equal(initial.apps.find(a => a.path === 'apps/taken').id, 'taken-2');
    assert.deepEqual(initial.places, ['custom']);
    await manifest('later', app);
    const state = async () => (await (await fetch(base + '/api/state')).json()).registry;
    const updated = await state();
    assert.equal(updated.apps.filter(a => a.id === 'later').length, 1);
    assert.deepEqual(updated, await registry());
    const modified = (await stat(registryFile)).mtimeMs;
    assert.deepEqual(await state(), updated);
    assert.equal((await stat(registryFile)).mtimeMs, modified);
    const plan = await (await fetch(base + '/api/plan?app=later&device=' + os.hostname().toLowerCase())).json();
    assert.equal(plan.installable, true);
    assert.equal(plan.kind, 'local');
    assert.deepEqual(updated.apps.find(a => a.id === 'later').installs, []);
  });
}
