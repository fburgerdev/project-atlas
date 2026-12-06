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
const written = [{ id: 'hestia-threads', app: 'dot', repo: 'fburgerdev/brain', path: 'Threads/', access: 'writes', intent: 'Threads as files.' }];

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
  assert.equal(all.find((c) => c.id === 'hestia-threads').path, 'Threads');
});

test('evaluate: holds, broken, not checked, idle', () => {
  const all = Object.fromEntries(allContracts(reg, written).map((c) => [c.id, c]));
  const facts = {
    manifests: {
      'fburgerdev/app-atlas': { manifest: { atlas: 1, name: 'Atlas' }, error: null },
      'fburgerdev/app-dot': { manifest: null, error: 'no atlas.json in the repo' },
    },
    paths: { 'fburgerdev/brain:Threads': true },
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
  assert.equal(evaluate(all['hestia-threads'], reg, { paths: { 'fburgerdev/brain:Threads': false } }).state, 'broken');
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
  assert.ok(g.nodes.find((n) => n.id === 'path:fburgerdev/brain:Threads'));
  const brain = neighbours(g, 'path:fburgerdev/brain:Threads');
  assert.deepEqual([...brain.nodes].sort(), ['app:dot', 'path:fburgerdev/brain:Threads']);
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
