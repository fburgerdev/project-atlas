import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { manifestProblem, validContracts, allContracts, evaluate, buildGraph, neighbours, contractsOf, summary, manifestKey } from '../public/contracts.js';
import { validManifest } from '../deploy-script.mjs';

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));

const reg = {
  apps: [
    { id: 'atlas', name: 'Atlas', repo: 'fburgerdev/app-atlas', requires: ['git'], installs: [{ device: 'laptop', url: 'http://127.0.0.1:4700/' }] },
    { id: 'dot', name: 'Hestia', repo: 'fburgerdev/app-dot', requires: ['llm'], optional: ['music'], installs: [{ device: 'pi', url: 'https://pi/' }, { device: 'laptop' }] },
  ],
  connections: [
    { id: 'claude', name: 'Claude', provides: 'llm', status: 'connected' },
    { id: 'chatgpt', name: 'ChatGPT', provides: 'llm', status: 'connected' },
    { id: 'github', name: 'GitHub', provides: 'git', check: 'github' },
  ],
  places: [],
};
const written = [{ id: 'hestia-threads', app: 'dot', repo: 'fburgerdev/data-project-atlas', path: 'apps/mnemo/Threads/', access: 'writes', intent: 'Threads as files.' }];

test('the manifest contract: format version, and the name Atlas knows the app by', () => {
  assert.equal(manifestProblem({ atlas: 1, name: 'Hestia' }, { name: 'Hestia' }), null);
  assert.match(manifestProblem({ name: 'Hestia' }, { name: 'Hestia' }), /"atlas": 1/);
  assert.match(manifestProblem({ atlas: 1, name: 'Dot' }, { name: 'Hestia' }), /Atlas knows the app as "Hestia"/);
  assert.match(manifestProblem([], null), /not an object/);
});

test("Atlas's own atlas.json meets both its contract and the install format", () => {
  const m = read('../atlas.json');
  assert.equal(manifestProblem(m, { name: 'Atlas' }), null);
  assert.equal(validManifest(m), null);
});

test('the seed contracts are valid', () => {
  assert.ok(validContracts(read('../seed/contracts.json')));
  assert.equal(validContracts({ contracts: [{ id: 'x', app: 'dot', repo: 'not a repo', path: 'a', access: 'writes', intent: '' }] }), false);
  assert.equal(validContracts({ contracts: [{ id: 'x', app: 'dot', repo: 'a/b', path: 'a', access: 'deletes', intent: '' }] }), false);
});

test('contracts follow from the registry, plus the written ones', () => {
  const all = allContracts(reg, written);
  const ids = all.map((c) => c.id);
  for (const id of ['manifest-atlas', 'manifest-dot', 'conn-dot-llm', 'conn-dot-music', 'device-dot-pi', 'device-dot-laptop', 'hestia-threads']) assert.ok(ids.includes(id), id);
  assert.equal(all.find((c) => c.id === 'hestia-threads').path, 'apps/mnemo/Threads');
});

test('evaluate: holds, broken, not checked, idle', () => {
  const all = Object.fromEntries(allContracts(reg, written).map((c) => [c.id, c]));
  const facts = {
    manifests: {
      'fburgerdev/app-atlas': { manifest: { atlas: 1, name: 'Atlas' }, error: null },
      'fburgerdev/app-dot': { manifest: null, error: 'no atlas.json in the repo' },
    },
    paths: { 'fburgerdev/data-project-atlas:apps/mnemo/Threads': true },
    checks: { github: true },
    probes: { 'dot@pi': 'down' },
  };
  const st = (id) => evaluate(all[id], reg, facts).state;
  assert.equal(st('manifest-atlas'), 'holds');
  assert.equal(st('manifest-dot'), 'broken');
  assert.equal(st('conn-dot-llm'), 'holds');
  assert.equal(st('conn-dot-music'), 'idle');
  assert.equal(st('conn-atlas-git'), 'holds');
  assert.equal(evaluate(all['conn-atlas-git'], reg, { checks: { github: false } }).state, 'broken');
  assert.equal(st('device-dot-pi'), 'broken');
  assert.equal(st('device-dot-laptop'), 'unknown');
  assert.equal(st('hestia-threads'), 'holds');
  assert.equal(evaluate(all['hestia-threads'], reg, { paths: { 'fburgerdev/data-project-atlas:apps/mnemo/Threads': false } }).state, 'broken');
  // GitHub not reachable: not checked, rather than broken.
  assert.equal(evaluate(all['manifest-dot'], reg, { manifests: { 'fburgerdev/app-dot': { error: 'GitHub did not answer', unreachable: true } } }).state, 'unknown');
  assert.equal(evaluate({ ...all['hestia-threads'], app: 'gone' }, reg, facts).state, 'broken');
});

test('the graph: one edge per provider, the manifest as a mark, the blast radius of a node', () => {
  const contracts = allContracts(reg, written);
  const results = Object.fromEntries(contracts.map((c) => [c.id, { state: c.id === 'manifest-dot' ? 'broken' : 'holds' }]));
  const g = buildGraph(reg, contracts, results, { devices: [{ id: 'laptop', hostname: 'flo' }] });
  const llm = g.edges.filter((e) => e.contract === 'conn-dot-llm').map((e) => e.to).sort();
  assert.deepEqual(llm, ['conn:chatgpt', 'conn:claude']);
  // No connection provides music: a dashed placeholder node.
  assert.ok(g.nodes.find((n) => n.id === 'cap:music')?.missing);
  const dot = g.nodes.find((n) => n.id === 'app:dot');
  assert.equal(dot.manifest.state, 'broken');
  assert.equal(dot.broken, true);
  assert.equal(g.nodes.find((n) => n.id === 'app:atlas').broken, false);
  assert.ok(!g.edges.some((e) => e.contract.startsWith('manifest-')));
  assert.ok(g.nodes.find((n) => n.id === 'path:fburgerdev/data-project-atlas:apps/mnemo/Threads'));
  const brain = neighbours(g, 'path:fburgerdev/data-project-atlas:apps/mnemo/Threads');
  assert.deepEqual([...brain.nodes].sort(), ['app:dot', 'path:fburgerdev/data-project-atlas:apps/mnemo/Threads']);
  assert.ok(contractsOf(g, 'app:dot').includes('manifest-dot'));
  assert.deepEqual(summary(results), { holds: contracts.length - 1, broken: 1, unknown: 0, idle: 0 });
});

test('an app in a folder of its repo: the manifest is read from that folder', () => {
  const reg = { apps: [{ id: 'chronos', name: 'Chronos', repo: 'fburgerdev/project-atlas', path: 'apps/chronos', requires: [], installs: [] }, { id: 'atlas', name: 'Atlas', repo: 'fburgerdev/project-atlas', path: 'apps/atlas', requires: [], installs: [] }] };
  const c = allContracts(reg).find((x) => x.id === 'manifest-chronos');
  assert.equal(c.path, 'apps/chronos');
  assert.equal(manifestKey(c.repo, c.path), 'fburgerdev/project-atlas/apps/chronos');
  const facts = { manifests: { 'fburgerdev/project-atlas/apps/chronos': { manifest: { atlas: 1, name: 'Chronos' }, error: null } } };
  assert.equal(evaluate(c, reg, facts).state, 'holds');
});

test('the brain contracts point at apps/mnemo in data-project-atlas, never at the old brain repo', () => {
  const seed = read('../seed/contracts.json').contracts;
  const ids = seed.map((c) => c.id);
  for (const id of ['hestia-core', 'hestia-threads', 'hestia-work', 'hestia-opportunities', 'mnemo-brain', 'hermes-brain', 'chronos-projects']) assert.ok(ids.includes(id), id);
  for (const c of seed) {
    assert.equal(c.repo, 'fburgerdev/data-project-atlas', c.id);
    assert.match(c.path, /^apps\/mnemo(\/|$)/, c.id);
  }
  assert.deepEqual(seed.filter((c) => c.access === 'writes').map((c) => c.app), ['dot', 'dot', 'dot', 'dot'], 'only Hestia writes the brain');
  const registry = read('../seed/registry.json');
  assert.equal(registry.apps.find((a) => a.id === 'mnemo').data.repo, 'fburgerdev/data-project-atlas');
  assert.equal(registry.apps.find((a) => a.id === 'mnemo').data.path, 'apps/mnemo');
  assert.match(registry.repoNotes['fburgerdev/brain'], /old/);
  const g = buildGraph({ apps: [{ id: 'mnemo', name: 'Mnemo', installs: [] }] }, allContracts({ apps: [{ id: 'mnemo', name: 'Mnemo' }] }, seed.filter((c) => c.app === 'mnemo')));
  assert.equal(g.nodes.find((n) => n.kind === 'path').sub, 'brain');
});

test('with brain: "mnemo", contracts stored on the old brain repo are read as apps/mnemo', async () => {
  const { onMnemo } = await import('../public/contracts.js');
  const doc = { contracts: [{ id: 'a', app: 'dot', repo: 'fburgerdev/brain', path: 'Threads/', access: 'writes', intent: '' }, { id: 'b', app: 'x', repo: 'o/r', path: 'p', access: 'reads', intent: '' }] };
  const out = onMnemo(doc);
  assert.deepEqual(out.contracts.map((c) => `${c.repo}:${c.path}`), ['fburgerdev/data-project-atlas:apps/mnemo/Threads', 'o/r:p']);
  assert.equal(doc.contracts[0].repo, 'fburgerdev/brain', 'the stored doc is not changed');
  assert.ok(validContracts(out));
});

test('a completed handover checks the owner even without a saved installation', () => {
  const moves = new Map([['dot',{from:'laptop',to:'hub'}]]);
  const rows = allContracts(reg,[],moves);
  const target = rows.find(c=>c.id==='device-dot-hub');
  const standby = rows.find(c=>c.id==='device-dot-laptop');
  const check = (owner,up) => evaluate(target,reg,{routes:{dot:{owner,up}}}).state;
  assert.equal(check('hub',true),'holds');
  assert.equal(check('hub',false),'broken');
  assert.equal(check('other',true),'unknown');
  assert.equal(evaluate(standby,reg).state,'idle');
  assert.equal(evaluate(rows.find(c=>c.id==='device-dot-pi'),reg,{probes:{'dot@pi':'down'}}).state,'broken');
  assert.equal(reg.apps[1].installs.length,2);
  assert.ok(buildGraph(reg,rows,{},{}).nodes.some(n=>n.ref==='hub'));
});
