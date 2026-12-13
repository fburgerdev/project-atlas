import { installKey } from './public/model.js';

export function serviceUrl(value, remote) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.replace(/\.$/, '');
    if (remote && /^(?:127\.|0\.|localhost$|.*\.localhost$|\[(?:::1|::|::ffff:[0-9a-f:]+)\]$)/i.test(host)) return null;
    return url.href;
  } catch { return null; }
}

export async function inspectService(url) {
  if (!url) return {};
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3500) });
    await response.body?.cancel();
    const headers = response.headers;
    if (response.status >= 500 || headers.has('x-atlas-loopback')) return {};
    return { up: true, preview: response.ok && headers.get('content-type')?.includes('text/html')
      && !headers.has('x-frame-options') && !/frame-ancestors/i.test(headers.get('content-security-policy') || '') };
  } catch { return {}; }
}

// Handover starts a worker without necessarily editing the registry.
// Report the actual process, retaining legacy IDs and local-only URLs.
export function withWorkers(registry, here, workers) {
  const running = new Map(workers.filter(w => w.pid).map(w => ['apps/' + w.name, w]));
  const apps = registry.apps.map(app => {
    const worker = running.get(app.path);
    if (!worker || !Number.isInteger(worker.port) || worker.port <= 0) return app;
    // Probe the managed listener even when an installed peer had no local URL.
    if (app.installs?.some(i => i.device === here)) {
      if (app.id === 'atlas') return app;
      return {...app, installs:app.installs.map(i=>i.device !== here ? i :
        {...i,url:'http://127.0.0.1:'+worker.port+'/'})};
    }
    return { ...app, installs: [...(app.installs || []), { device:here, url:'http://127.0.0.1:' + worker.port + '/' }] };
  });
  return { ...registry, apps };
}

export async function collectInstances({ registry, here, peers, request, inspectLocal, inspect = inspectService, services, autoPaired = () => false, remembered = new Map() }) {
  const reports = new Map(await Promise.all(peers.filter(id => id !== here).map(async id => {
    try { return [id, await request(id)]; } catch { return [id, null]; }
  })));
  const installs = new Map(registry.apps.flatMap(app => (app.installs || []).map(install =>
    [installKey(app.id, install.device), { app, install }])));
  for (const [device, report] of reports) {
    if (report) {
      const discovered = Object.entries(report).flatMap(([key, row]) => {
        if (!row || !/^[a-z0-9][a-z0-9-]*$/.test(row.appId) || key !== installKey(row.appId, device)) return [];
        return [[key, { app: { id: row.appId, name: String(row.name || row.appId) },
          install: { device, desktop: row.native === true, url: serviceUrl(row.url, true) } }]];
      });
      remembered.set(device, discovered);
    }
    for (const [key, entry] of remembered.get(device) || []) {
      if (!installs.has(key)) installs.set(key, entry);
    }
  }
  return Promise.all([...installs.values()].map(async ({ app, install }) => {
    const device = install.device, key = installKey(app.id, device);
    const local = device === here;
    const published = serviceUrl(services[device]?.[app.path?.split('/').pop() || app.id], true);
    const url = local ? serviceUrl(install.url, false)
      : published || (!autoPaired(device) && serviceUrl(install.url, true)) || null;
    const report = local ? await inspectLocal(app, install) : reports.get(device)?.[key];
    const service = local ? report : await inspect(url);
    const status = report?.status === 'unreachable' ? 'unreachable'
      : service?.up || report?.status === 'running' ? 'running'
      : report?.status === 'stopped' ? 'stopped' : 'unverified';
    const openUrl = status === 'running' && service?.up ? url : null;
    return { key, appId: app.id, name: app.name, device, deviceName: registry.deviceNames?.[device] || device,
      status, revision: status === 'running' && /^[a-f0-9]{40}$/.test(report?.revision) ? report.revision : null, checkedAt: new Date().toISOString(), openUrl, previewUrl: app.id !== 'atlas' && service?.preview ? openUrl : null,
      native: !!install.desktop, icon: '/api/icon/' + encodeURIComponent(app.id) };
  }));
}
