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

function peerAddress(live,device,name) {
  return live.handovers?.services?.[device]?.[name] || live.handovers?.manualServices?.[device]?.[name];
}
export function liveInstall(app,install,live) {
  if (!live.handovers?.autoPaired?.includes(install.device)) return install;
  const name = app.path?.split('/').pop() || app.id;
  return {...install,url:live.handovers.services?.[install.device]?.[name] || ''};
}
export function launcherAction(app, live, runners = []) {
  if (app.path === 'apps/lyra' && live.handovers?.lyra) {
    const lyra = live.handovers.lyra;
    return lyra.url ? { label: 'Open', url: lyra.url, device: lyra.owner } : { label: 'Details' };
  }
  const name = app.path?.split('/')[1] || app.id;
  const transfer = live.handovers?.records?.[name];
  const here = live.selfDevice || live.devices.find(d => d.self)?.id;
  const owner = live.handovers?.owners?.[name];
  const installs = (app.installs || []).map(install => liveInstall(app,install,live));
  if (owner && owner !== here) {
    const install = installs.find(i => i.device === owner && !i.local && i.url && URL.canParse(i.url)
      && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(i.url).hostname));
    const url = peerAddress(live,owner,name) || install?.url;
    return url && /^https?:\/\//i.test(url) ? { label: 'Open', url, device: owner } : { label: 'Details' };
  }
  if (transfer && !['here', 'checking'].includes(transfer.phase)) {
    const url = !owner && transfer.phase === 'away' && peerAddress(live,transfer.to,transfer.app);
    return url && /^https?:\/\//i.test(url) ? { label: 'Open', url, device: transfer.to } : { label: 'Details' };
  }
  const local = installs.find(i => i.device === here);
  if (live.instance && local?.prepared) return {label:'Start',runner:name,device:here};
  const runner = runners.find(r => app.path === 'apps/' + r.name);
  const probe = i => live.probes?.[installKey(app.id, i.device)];
  const reachable = (owner ? [local] : [local, ...installs]).find(i => i && /^https?:\/\//i.test(i.url) && probe(i) === 'up');
  if (reachable) return { label: 'Open', url: reachable.url, device: reachable.device };
  if (local?.desktop && probe(local) === 'up') return { label: 'Open', desktop: true, device: here };
  if (runner?.state === 'up' && runner.port)
    return { label: 'Open', url: `http://127.0.0.1:${runner.port}/`, device: here };
  if (runner && ['stopped', 'crashed'].includes(runner.state))
    return { label: 'Start', runner: runner.name, device: here };
  if ((!runner && (!installs.length || (here && !local))) || (local?.desktop && probe(local) === 'down'))
    return { label: 'Install', device: here };
  return { label: 'Details' };
}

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

export function runningSlide(rows, key, delta = 0) {
  const current = Math.max(0, rows.findIndex(row => row.key === key));
  const index = Math.max(0, Math.min(rows.length - 1, current + delta));
  const row = rows[index];
  if (!row) return { index, row: null, preview: '' };
  const available = !['unreachable', 'unverified', 'offline', 'unknown', 'stopped'].includes(row.status);
  return { index, row, available, preview: available && !row.native && row.appId !== SELF_APP ? row.previewUrl || '' : '' };
}

export function runningStep(key, dx = 0, dy = 0) {
  if (key === 'ArrowRight') return 1;
  if (key === 'ArrowLeft') return -1;
  return Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) ? -Math.sign(dx) : 0;
}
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
