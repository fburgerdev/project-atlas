import { promises as fs } from 'node:fs';
import path from 'node:path';

const appName = /^[a-z0-9][a-z0-9-]*$/;
function serviceUrl(value) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
  return null;
}

// Publish only services installed on this coordinator in the single-device deployment.
export function localDirectory(registry, device, atlasPort, transfers = {}, peerUrls = {}) {
  const apps = Object.create(null);
  for (const app of registry.apps) {
    const name = /^apps\/([a-z0-9-]+)$/.exec(app.path)?.[1] || app.id;
    const install = app.installs?.find(entry => entry.device === device && serviceUrl(entry.url));
    if (!appName.test(name)) continue;
    const record = transfers[name];
    if (!record || ['checking', 'here'].includes(record.phase)) {
      if (install) apps[name] = serviceUrl(install.url);
    } else if (record.phase === 'away') {
      const url = serviceUrl(peerUrls[record.to]?.[name] || app.installs?.find(i => i.device === record.to && !i.local)?.url);
      if (url) apps[name] = url;
    }
  }
  apps.atlas = 'http://127.0.0.1:' + atlasPort + '/';
  return apps;
}

// The same read-only API is served by the coordinator and the local test reader.
export async function discoveryRoute(req, res, pathname, directory) {
  const match = /^\/api\/discovery(?:\/([a-z0-9][a-z0-9-]*))?$/.exec(pathname);
  let status = 200, body;
  if (!match) { status = 404; body = { error: 'unknown route' }; }
  else if (req.method !== 'GET') { status = 405; body = { error: 'GET required' }; }
  else {
    try {
      const { apps, cached } = await directory();
      const name = match[1];
      if (!name) body = { apps, cached };
      else if (Object.hasOwn(apps, name)) body = { name, url: apps[name], cached };
      else { status = 404; body = { error: 'unknown app', cached }; }
    } catch { status = 503; body = { error: 'discovery directory unavailable' }; }
  }
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function validApps(apps) {
  return apps && typeof apps === 'object' && !Array.isArray(apps)
    && Object.entries(apps).every(([name, url]) => appName.test(name) && typeof url === 'string' && serviceUrl(url));
}

export function cachedDirectory(coordinator, dataDir) {
  const endpoint = new URL('/api/discovery', coordinator).href;
  const file = path.join(dataDir, 'discovery-cache.json');
  let pending;
  async function refresh() {
    let apps;
    try {
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(2000), redirect: 'error' });
      if (!response.ok) throw new Error('coordinator unavailable');
      const snapshot = await response.json();
      if (snapshot.cached !== false || !validApps(snapshot.apps)) throw new Error('invalid directory');
      apps = snapshot.apps;
    } catch {
      const cache = JSON.parse(await fs.readFile(file, 'utf8'));
      if (cache.endpoint !== endpoint || !validApps(cache.apps)) throw new Error('invalid cache');
      return { apps: cache.apps, cached: true };
    }
    const snapshot = JSON.stringify({ endpoint, apps });
    const previous = await fs.readFile(file, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (snapshot !== previous) {
      await fs.writeFile(file + '.tmp', snapshot);
      await fs.rename(file + '.tmp', file);
    }
    return { apps, cached: false };
  }
  return () => pending ??= refresh().finally(() => { pending = undefined; });
}
