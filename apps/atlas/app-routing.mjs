import http from 'node:http';
import https from 'node:https';
import { privateRequest } from './client/private-request.mjs';

const appName = /^[a-z0-9][a-z0-9-]*$/;
const loopback = host => ['127.0.0.1', '[::1]', 'localhost'].includes(host);
const prefix = '/api/apps/';
const blockedHeaders = new Set(['host', 'connection', 'proxy-connection', 'proxy-authorization',
  'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'forwarded']);

function headers(source) {
  const nominated = (source.connection || '').toLowerCase().split(',').map(s => s.trim());
  return Object.fromEntries(Object.entries(source).filter(([k]) => !blockedHeaders.has(k) &&
    !nominated.includes(k) && !/^(?:x-forwarded-|tailscale-|x-atlas-device$)/.test(k)));
}

// resolve() supplies the director's recorded device on every request. Device
// service URLs come from this Atlas's configuration, never the incoming URL.
export function appRouting({ registry, device, owners, peerServices, port, resolve }) {
  async function inventory() {
    const [reg, here, ownership] = await Promise.all([registry(), device(), owners()]);
    const entries = new Map();
    for (const app of reg.apps) {
      const name = /^apps\/([a-z0-9-]+)$/.exec(app.path)?.[1] || app.id;
      if (!appName.test(name) || name === 'atlas' || !Object.hasOwn(ownership, name)) continue;
      const owner = ownership[name];
      const local = owner === here;
      const install = app.installs?.find(i => i.device === owner && i.url && (local || !i.local));
      const peerAddress = peerServices[owner]?.[name];
      let address = local ? install?.url : peerAddress || install?.url;
      // Only a configured tunnel can give a remote owner a loopback address.
      if (!local && !peerAddress && address && URL.canParse(address) && loopback(new URL(address).hostname)) address = null;
      // Reconciled catalogues can contain both a historical ID and the
      // shipped ID for the same app path. Keep the configured installation.
      if (!entries.get(name)?.address) entries.set(name, { owner, address, local });
    }
    return entries;
  }
  async function directory() {
    const apps = Object.create(null);
    for (const name of (await inventory()).keys())
      apps[name] = 'http://127.0.0.1:' + port() + prefix + name + '/';
    apps.atlas = 'http://127.0.0.1:' + port() + '/';
    return { apps, cached: false };
  }
  async function handle(req, res) {
    const fail = (status, error) => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error }));
    };
    const match = /^\/api\/apps\/([a-z0-9][a-z0-9-]*)\/(.*)$/s.exec(req.url);
    if (!match) return fail(404, 'Unknown Atlas app route');
    // A tailnet proxy connecting to the loopback listener must never gain
    // loopback authority on an app. Likewise reject browser cross-site writes.
    let trusted = false;
    try { trusted = privateRequest(req); } catch { /* malformed host */ }
    if (!trusted || req.headers['x-atlas-routed'] || req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host))
      return fail(403, 'Use the local Atlas app route');
    if (['CONNECT', 'TRACE'].includes(req.method) || req.headers.upgrade) return fail(405, 'Unsupported app request');
    let entry;
    try { entry = resolve ? await resolve(match[1]) : (await inventory()).get(match[1]); }
    catch { return fail(503, 'Cannot verify app ownership. Reconnect the Managing Director.'); }
    if (!entry) return fail(404, 'No registered owner for this app');
    const offline = () => fail(503, 'Check the registered service and connection to ' + entry.owner + '.');
    let base;
    try { base = new URL(entry.address); } catch { return offline(); }
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash ||
      (loopback(base.hostname) && Number(base.port || 80) === port())) return offline();
    // These capabilities explicitly grant access on one machine only.
    if ((!entry.local || !loopback(base.hostname)) && Object.keys(req.headers).some(key =>
      ['x-atlas-athena', 'x-atlas-account', 'x-atlas-delegate', 'x-hermes-ui'].includes(key)))
      return fail(403, 'This capability requires a service on the same device');
    const upstream = (base.protocol === 'https:' ? https : http).request(base, {
      method: req.method, path: base.pathname.replace(/\/$/, '') + '/' + match[2],
      headers: { ...headers(req.headers), 'x-atlas-routed': '1', ...(!entry.local && { forwarded: 'for=unknown' }) },
    }, response => {
      const out = headers(response.headers);
      if (out.location) {
        try {
          const dest = new URL(out.location, new URL(upstream.path, base.origin));
          if (dest.origin === base.origin && dest.pathname.startsWith(base.pathname.replace(/\/$/, '') + '/'))
            out.location = prefix + match[1] + '/' + dest.pathname.slice(base.pathname.replace(/\/$/, '').length + 1) + dest.search + dest.hash;
        } catch { /* Preserve non-standard app response. */ }
      }
      // App content is served under Atlas's origin. Isolate active documents.
      out['content-security-policy'] = 'sandbox';
      out['x-content-type-options'] = 'nosniff';
      res.writeHead(response.statusCode, out);
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.setTimeout(120000, () => upstream.destroy(new Error('Owner timed out')));
    upstream.on('error', offline);
    res.once('close', () => upstream.destroy());
    req.once('error', () => upstream.destroy());
    req.pipe(upstream);
  }
  return { directory, handle };
}
