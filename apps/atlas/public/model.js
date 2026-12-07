// Pure logic shared by the browser and the tests: no I/O here.
// Apps declare capabilities, not providers; a capability is met when any connection providing it is up.

export const CAPABILITIES = {
  llm: 'Language model',
  google: 'Mail and calendar',
  music: 'Music streaming',
  network: 'Private network',
  git: 'Code and data repos',
};

// A connection is up when its live check says so, or, without a check, when it is recorded as connected.
export function connectionUp(conn, checks = {}) {
  if (conn.check && conn.check in checks) return checks[conn.check] === true;
  return conn.status === 'connected';
}

export function providers(cap, registry, checks) {
  return registry.connections.filter((c) => c.provides === cap && connectionUp(c, checks));
}

export const isMet = (cap, registry, checks) => providers(cap, registry, checks).length > 0;

export function unmetRequired(app, registry, checks) {
  return (app.requires || []).filter((cap) => !isMet(cap, registry, checks));
}

export const installKey = (appId, deviceId) => `${appId}@${deviceId}`;

// What to show for one install: blocked (a required capability is missing) wins over up/down.
export function installState(app, install, registry, checks, probes = {}) {
  if (unmetRequired(app, registry, checks).length) return 'blocked';
  const live = probes[installKey(app.id, install.device)];
  if (live) return live; // a desktop app is checked without an address (server.mjs, probes)
  return install.url ? 'unknown' : 'recorded';
}

export function slug(name) {
  return String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';
}

export function uniqueId(base, taken) {
  let id = slug(base), n = 2;
  while (taken.includes(id)) id = `${slug(base)}-${n++}`;
  return id;
}

// Light shape check before the server writes the registry.
export function validRegistry(r) {
  return !!r && typeof r === 'object'
    && Array.isArray(r.apps) && Array.isArray(r.connections) && Array.isArray(r.places)
    && r.apps.every((a) => a && typeof a.id === 'string' && typeof a.name === 'string' && Array.isArray(a.installs || []))
    && r.connections.every((c) => c && typeof c.id === 'string' && typeof c.provides === 'string');
}

// Atlas itself: always first, highlighted, and never removed from the device it runs on.
export const SELF_APP = 'atlas';
export const isSelfApp = (app) => app?.id === SELF_APP;

// Apps in the registry's own order, Atlas first, numbered from 1.
export const sortedApps = (apps) => [...apps.filter(isSelfApp), ...apps.filter((a) => !isSelfApp(a))];

// What kind of credential a connection takes: 'key' (an API key), 'google' (a Google sign-in), or 'none'.
export function kindOf(conn) {
  if (conn.kind) return conn.kind;
  if (['claude', 'chatgpt', 'openai', 'anthropic'].includes(conn.id)) return 'key';
  if (conn.id === 'google') return 'google';
  return 'none';
}
