// Contracts: Atlas's ground truth that every app, device and connection has to match.
// Pure logic shared by the server, the browser and the tests: no I/O here.
//
// Two sources of contracts:
// - implied by the registry: every app with a repo carries a manifest (atlas.json); every required
//   capability needs a working connection; every install answers where it was recorded.
// - written by Florian, kept in data-atlas (contracts/contracts.json): a path in a repo that an app
//   writes or reads (a brain folder, a file another app reads), with its intent in plain words.
//
// A contract is never bent to suit an app: when one breaks, the app is what gets repaired.

import { CAPABILITIES, isMet, providers, installKey } from './model.js';

export const MANIFEST_VERSION = 1;

// Node ids in the graph.
export const node = {
  app: (id) => `app:${id}`,
  device: (id) => `device:${id}`,
  conn: (id) => `conn:${id}`,
  cap: (cap) => `cap:${cap}`,
  path: (repo, p) => `path:${repo}:${p}`,
};

const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const PATH = /^[^\0<>:"|?*\\]+$/;
export const cleanPath = (p) => String(p || '').trim().replace(/^\/+|\/+$/g, '');

// Atlas's side of the manifest contract: what every app's atlas.json must hold.
// The install fields (port, health, linux, env) stay optional here; deploy-script.mjs checks them when installing.
export function manifestProblem(m, app) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return 'atlas.json is not an object';
  if (m.atlas !== MANIFEST_VERSION) return `atlas.json needs "atlas": ${MANIFEST_VERSION} (the format version)`;
  if (typeof m.name !== 'string' || !m.name.trim()) return 'atlas.json needs a name';
  if (app && m.name !== app.name) return `atlas.json says "${m.name}", Atlas knows the app as "${app.name}"`;
  if (m.about !== undefined && typeof m.about !== 'string') return 'about must be text';
  return null;
}

// A contract Florian writes: an app writes or reads a path in a repo.
export function validContract(c) {
  return !!c && typeof c === 'object'
    && typeof c.id === 'string' && /^[a-z0-9-]+$/.test(c.id)
    && typeof c.app === 'string' && c.app
    && typeof c.repo === 'string' && REPO.test(c.repo)
    && typeof c.path === 'string' && cleanPath(c.path) && PATH.test(c.path)
    && ['writes', 'reads'].includes(c.access)
    && typeof c.intent === 'string';
}

export const validContracts = (doc) => !!doc && Array.isArray(doc.contracts) && doc.contracts.every(validContract);

// An app's manifest: atlas.json at the root of its repo, or in its folder (project-atlas: apps/<name>).
export const manifestKey = (repo, dir = '') => (dir ? `${repo}/${dir}` : repo);

// The brain is apps/mnemo in data-project-atlas (docs/data.md "Mnemo: the brain"); fburgerdev/brain is
// its old repo, read only until Florian archives it.
export const BRAIN_REPO = 'fburgerdev/data-project-atlas';
export const BRAIN_DIR = 'apps/mnemo';
export const OLD_BRAIN_REPO = 'fburgerdev/brain';
// Contracts written on the old brain repo, read as the same paths in apps/mnemo (once Atlas has
// brain: "mnemo"). Only how they are read: the stored file is left as it is.
export const onMnemo = (doc) => ({
  ...doc,
  contracts: (doc.contracts || []).map((c) => (c.repo === OLD_BRAIN_REPO ? { ...c, repo: BRAIN_REPO, path: `${BRAIN_DIR}/${cleanPath(c.path)}` } : c)),
});
const shortRepo = (repo, p = '') => {
  if (repo === OLD_BRAIN_REPO) return 'brain (old repo)';
  if (repo === BRAIN_REPO && (p === BRAIN_DIR || String(p).startsWith(BRAIN_DIR + '/'))) return 'brain';
  return repo.split('/')[1] || repo;
};

// Every contract, implied and written, in one list. Each: { id, kind, from, to, intent, written, ... }.
export function allContracts(reg, written = [], moves = new Map()) {
  const out = [];
  for (const app of reg.apps || []) {
    if (app.repo) out.push({
      id: `manifest-${app.id}`, kind: 'manifest', app: app.id, repo: app.repo, ...(app.path ? { path: app.path } : {}),
      from: node.app(app.id), to: node.app('atlas'),
      intent: `${app.name}'s repo carries atlas.json (format ${MANIFEST_VERSION}) naming it "${app.name}", so Atlas can read what it is.`,
    });
    for (const [cap, required] of [...(app.requires || []).map((c) => [c, true]), ...(app.optional || []).map((c) => [c, false])]) {
      out.push({
        id: `conn-${app.id}-${cap}`, kind: 'connection', app: app.id, cap, required,
        from: node.app(app.id), to: node.cap(cap),
        intent: `${app.name} ${required ? 'needs' : 'uses, if there,'} a working connection for ${(CAPABILITIES[cap] || cap).toLowerCase()}.`,
      });
    }
    const move = moves.get(app.id);
    const installs = [...(app.installs || [])];
    if (move && !installs.some(i => i.device === move.to)) installs.push({device:move.to});
    for (const i of installs) {
      const owner = move && [move.from,move.to].includes(i.device) ? move.to : null;
      out.push({
        id: `device-${app.id}-${i.device}`, kind: 'device', app: app.id, device: i.device, url: i.url || '',
        from: node.app(app.id), to: node.device(i.device),
        ...(owner && {owner}),
        intent: owner ? (i.device === owner ? app.name+' answers through Atlas on '+owner+'.' :
          app.name+' is on standby here after handover to '+owner+'.') : i.url ? `${app.name} runs on ${i.device} and answers at ${i.url}.` : `${app.name} runs on ${i.device}.`,
      });
    }
  }
  for (const c of written) {
    const app = (reg.apps || []).find((a) => a.id === c.app);
    out.push({
      ...c, kind: 'path', written: true, path: cleanPath(c.path),
      from: node.app(c.app), to: node.path(c.repo, cleanPath(c.path)),
      intent: c.intent || `${app?.name || c.app} ${c.access} ${shortRepo(c.repo, cleanPath(c.path))}/${cleanPath(c.path)}.`,
    });
  }
  return out;
}

// What the checker found for one contract.
// facts: { manifests: { repo: { manifest, error } }, paths: { 'repo:path': true|false }, checks, probes }
// state: holds | broken | unknown (not checked yet, or the check could not run) | idle (optional and not there).
export function evaluate(c, reg, facts = {}) {
  const app = (reg.apps || []).find((a) => a.id === c.app);
  if (!app) return { state: 'broken', detail: `no app "${c.app}" in Atlas` };
  if (c.kind === 'manifest') {
    const m = facts.manifests?.[manifestKey(c.repo, c.path)];
    if (!m) return { state: 'unknown', detail: 'not read yet' };
    if (m.error) return { state: m.unreachable ? 'unknown' : 'broken', detail: m.error };
    const bad = manifestProblem(m.manifest, app);
    return bad ? { state: 'broken', detail: bad } : { state: 'holds', detail: 'atlas.json is in the repo and readable' };
  }
  if (c.kind === 'connection') {
    const by = providers(c.cap, reg, facts.checks || {}).map((x) => x.name);
    if (isMet(c.cap, reg, facts.checks || {})) return { state: 'holds', detail: `through ${by.join(' or ')}` };
    return c.required ? { state: 'broken', detail: 'no working connection' } : { state: 'idle', detail: 'optional, none working' };
  }
  if (c.kind === 'device') {
    if (c.owner) {
      if (c.device !== c.owner) return {state:'idle',detail:'handed over to '+c.owner};
      const route = facts.routes?.[c.app];
      if (!route || route.owner !== c.owner) return {state:'unknown',detail:'owner route not checked'};
      return route.up ? {state:'holds',detail:'active owner answered through Atlas'} :
        {state:'broken',detail:'cannot reach the active owner through Atlas'};
    }
    if (!c.url) return { state: 'unknown', detail: 'recorded without an address, so not checked' };
    const p = facts.probes?.[installKey(c.app, c.device)];
    if (p === 'up') return { state: 'holds', detail: 'answers' };
    if (p === 'down') return { state: 'broken', detail: `does not answer at ${c.url}` };
    return { state: 'unknown', detail: 'not probed yet' };
  }
  if (c.kind === 'path') {
    const v = facts.paths?.[`${c.repo}:${c.path}`];
    if (v === true) return { state: 'holds', detail: `${c.path} exists in ${c.repo}` };
    if (v === false) return { state: 'broken', detail: `${c.path} is missing in ${c.repo}` };
    return { state: 'unknown', detail: 'not checked yet' };
  }
  return { state: 'unknown', detail: 'unknown kind of contract' };
}

// The graph: nodes in three columns (devices | apps | connections, then repo paths) and one edge per contract.
// A capability has no node of its own: its edge goes to every connection that provides it.
export function buildGraph(reg, contracts, results = {}, live = {}) {
  const nodes = new Map();
  const add = (id, n) => { if (!nodes.has(id)) nodes.set(id, { id, ...n }); };
  const devName = (id) => reg.deviceNames?.[id] || (live.devices || []).find((d) => d.id === id)?.hostname || id;

  for (const app of reg.apps || []) add(node.app(app.id), { col: 1, label: app.name, kind: 'app', ref: app.id, self: app.id === 'atlas' });
  for (const id of new Set([...(live.devices || []).map((d) => d.id), ...(reg.apps || []).flatMap((a) => (a.installs || []).map((i) => i.device))]))
    add(node.device(id), { col: 0, label: devName(id), kind: 'device', ref: id });
  for (const c of reg.connections || []) add(node.conn(c.id), { col: 2, label: c.name, kind: 'connection', ref: c.id, sub: c.provides });

  const edges = [];
  for (const c of contracts) {
    const r = results[c.id] || { state: 'unknown', detail: '' };
    if (c.kind === 'connection') {
      const conns = (reg.connections || []).filter((x) => x.provides === c.cap);
      if (!conns.length) {
        add(node.cap(c.cap), { col: 2, label: CAPABILITIES[c.cap] || c.cap, kind: 'connection', missing: true, sub: c.cap });
        edges.push({ contract: c.id, from: c.from, to: node.cap(c.cap), state: r.state, optional: !c.required });
      }
      for (const x of conns) edges.push({ contract: c.id, from: c.from, to: node.conn(x.id), state: r.state, optional: !c.required });
      continue;
    }
    if (c.kind === 'manifest') {
      // Every app has this one with Atlas, so it is a mark on the app's node rather than an edge.
      const n = nodes.get(c.from); if (n) n.manifest = { contract: c.id, state: r.state };
      continue;
    }
    if (c.kind === 'device') add(c.to, { col:0, label:devName(c.device), kind:'device', ref:c.device });
    if (c.kind === 'path') add(c.to, { col: 2, label: `${c.path}/`, kind: 'path', sub: shortRepo(c.repo, c.path), repo: c.repo, path: c.path });
    edges.push({ contract: c.id, from: c.from, to: c.to, state: r.state });
  }
  // A node is broken when one of its contracts is.
  for (const n of nodes.values()) {
    n.broken = n.manifest?.state === 'broken' || edges.some((e) => (e.from === n.id || e.to === n.id) && e.state === 'broken');
  }
  return { nodes: [...nodes.values()], edges };
}

// The contracts a node is part of: its edges, and for an app its manifest too.
export function contractsOf(graph, id) {
  const n = graph.nodes.find((x) => x.id === id);
  return [...new Set([...(n?.manifest ? [n.manifest.contract] : []), ...graph.edges.filter((e) => e.from === id || e.to === id).map((e) => e.contract)])];
}

// What a node touches: the edges and nodes one step away (the blast radius of a change to it).
export function neighbours(graph, id) {
  const edges = graph.edges.filter((e) => e.from === id || e.to === id);
  return { edges, nodes: new Set([id, ...edges.flatMap((e) => [e.from, e.to])]) };
}

export function summary(results) {
  const s = { holds: 0, broken: 0, unknown: 0, idle: 0 };
  for (const r of Object.values(results)) s[r.state] = (s[r.state] || 0) + 1;
  return s;
}
