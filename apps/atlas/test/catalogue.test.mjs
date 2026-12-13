import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { reconcileCatalogue } from '../catalogue.mjs';

const root = new URL('../../../', import.meta.url);
const json = async path => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const seed = await json('apps/atlas/seed/registry.json');

test('fresh registry covers every shipped manifest with its agreed description', async () => {
  const expected = {
    Agora: 'People, teams and permissions', Athena: 'Productivity management', Atlas: 'Workspace management',
    Chronos: 'Calendar and time', Daedalus: 'Artifact improvement', Dio: 'Video player',
    Hermes: 'Message centralization', Hestia: 'Everyday workflow', Ktesios: 'File server',
    Lyra: 'Music player', Mnemo: 'Knowledge management', Odysseus: 'Web browser', Talos: 'Coding management',
  };
  const registry = reconcileCatalogue({ ...seed, apps: [] }, seed.apps);
  assert.deepEqual(registry, seed);
  assert.equal(registry.apps.length, Object.keys(expected).length);
  assert.deepEqual(Object.fromEntries(registry.apps.map(a => [a.name, a.about])), expected);
  const shipped = [];
  for (const dir of await readdir(new URL('apps/', root), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const path = 'apps/' + dir.name;
    if (!(await readdir(new URL(path, root))).includes('atlas.json')) continue;
    const { name, about } = await json(path + '/atlas.json');
    shipped.push(path);
    assert.deepEqual(registry.apps.filter(a => a.path === path).map(a => [a.name, a.about]), [[name, about]]);
  }
  assert.deepEqual(shipped.sort(), registry.apps.map(a => a.path).sort());
});

test('saved registry upgrades shipped defaults and restores missing IDs while preserving edits', () => {
  const apps = [
    { id: 'dot', name: 'Inbox', about: 'Threads, inbox and the brain', installs: [{ device: 'work', url: 'https://work.example/inbox' }] },
    { id: 'custom', name: 'Music', about: 'Music', installs: [] },
    { id: 'echo', name: 'Lyra', about: 'My playlist', installs: [] },
    { id: 'browser', name: 'Odysseus', about: '', installs: [] },
  ];
  const registry = { apps, deviceNames: { work: 'Desktop' }, deviceSsh: { work: 'work-pc' }, places: [], connections: [] };
  const expected = structuredClone(registry);
  expected.apps[0].about = 'Everyday workflow';
  expected.apps.push(...seed.apps.filter(app => !apps.some(saved => saved.id === app.id)));
  assert.deepEqual(reconcileCatalogue(registry, seed.apps), expected);
  assert.deepEqual(reconcileCatalogue(registry, seed.apps), expected);
});

test('already migrated registry keeps every field and its ordering', () => {
  const migrated = structuredClone(seed);
  migrated.apps.reverse();
  assert.deepEqual(reconcileCatalogue(structuredClone(migrated), seed.apps), migrated);
});

test('upgrade only the old Daedalus spelling on its registered path', () => {
  const prior = seed.apps.find(a=>a.id==='deadalus');
  for (const name of ['Deadalus','Custom']) {
    const saved = {apps:[{...prior,name}]};
    assert.equal(reconcileCatalogue(saved,seed.apps).apps[0].name,name==='Custom' ? name : 'Daedalus');
  }
});
