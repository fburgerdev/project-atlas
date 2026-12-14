// Only HTTPS Serve handlers bound to this Hub's own loopback services
// are usable across devices. A Funnel endpoint is public and is excluded.
export function publishedServices(status, dns, services) {
  const result = Object.create(null);
  if (!dns || !/^[a-z0-9.-]+\.ts\.net$/i.test(dns)) return result;
  for (const [authority, web] of Object.entries(status?.Web || {})) {
    const [host, rawPort] = authority.split(':');
    const port = Number(rawPort);
    if (authority !== host + ':' + port || host.toLowerCase() !== dns.toLowerCase() ||
        !Number.isInteger(port) || port < 1 || port > 65535 ||
        status.TCP?.[port]?.HTTPS !== true || status.AllowFunnel?.[authority]) continue;
    const handlers = Object.entries(web?.Handlers || {});
    for (const [mount, handler] of handlers) {
      if (!validMount(mount)) continue;
      const base = mount.replace(/\/?$/,'/');
      if (handlers.some(([other]) => other !== mount && other.startsWith(base))) continue;
      const match = /^http:\/\/(?:127\.0\.0\.1|localhost):([0-9]+)\/?$/.exec(handler?.Proxy);
      if (!match) continue;
      for (const [name, localPort] of Object.entries(services)) {
        if (localPort !== Number(match[1])) continue;
        const address = new URL(base,'https://' + authority).href;
        if (result[name] && result[name] !== address)
          throw new Error('Multiple private routes for ' + name + ' on ' + dns + ': ' + result[name] + ' and ' + address);
        result[name] = address;
      }
    }
  }
  return result;
}

export function validMount(value) {
  return /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(value) &&
    !value.split('/').some(part => part === '.' || part === '..');
}

export function hubEndpoint(base, route) {
  const url = new URL(base);
  url.pathname = url.pathname.replace(/\/?$/,'/') + route;
  return url;
}

export async function locateHub(device, candidates, request = fetch) {
  if (!device.online || device.self || !/^[a-z0-9.-]+\.ts\.net$/i.test(device.dns)) return null;
  for (const address of new Set([...candidates,'https://'+device.dns+'/','https://'+device.dns+':8443/'])) {
    try {
      const url = new URL(address);
      if (url.protocol !== 'https:' || url.hostname !== device.dns || url.username || url.password ||
          !validMount(url.pathname) || url.search || url.hash) continue;
      const reply = await request(hubEndpoint(url,'api/hub/identity'), {
        redirect:'error',signal:AbortSignal.timeout(2000)
      });
      if (!reply.ok || !reply.headers.get('content-type')?.includes('application/json')) {
        await reply.body?.cancel(); continue;
      }
      const reader = reply.body.getReader();
      let size = 0;
      const chunks = [];
      while (size <= 4096) {
        const {done,value} = await reader.read();
        if (done) break;
        size += value.length;
        chunks.push(value);
      }
      if (size > 4096) { await reader.cancel(); continue; }
      const identity = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (identity.protocol === 'atlas-hub-v1' && identity.device === device.id && identity.dns === device.dns)
        return url.href;
    } catch { /* Another service, an older Hub or an offline device. */ }
  }
  return null;
}

export async function publishService(run, dns, name, localPort, {allowSudo=false}={}) {
  if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535 ||
      !/^[a-z0-9.-]+\.ts\.net$/i.test(dns)) throw new Error('Missing local service port or Tailscale DNS name');
  async function inspect() {
    const result = await run('tailscale',['serve','status','--json']);
    if (!result.ok) throw new Error('Cannot inspect Tailscale Serve on this device');
    const status = JSON.parse(result.out) ?? {};
    if (!status || typeof status !== 'object' || Array.isArray(status)) throw new Error('Invalid Tailscale Serve status');
    return {status,url:publishedServices(status,dns,{[name]:localPort})[name]};
  }
  const {status,url} = await inspect();
  if (url) return url;
  const used = new Set(Object.keys(status.TCP || {}).map(Number));
  for (const authority of [...Object.keys(status.Web || {}), ...Object.keys(status.AllowFunnel || {})])
    used.add(Number(authority.split(':').pop()));
  const port = [443,8443,10000,...Array.from({length:32},(_,i) => 10001+i)].find(p => !used.has(p));
  if (!port) throw new Error('No unused Tailscale Serve port available');
  const args = ['serve','--bg','--https='+port,'http://127.0.0.1:'+localPort];
  let result = await run('tailscale',args);
  if (!result.ok && allowSudo && /permission|access denied|must be root|operation not permitted|sudo/i.test(result.err || '')) {
    if (JSON.stringify((await inspect()).status) !== JSON.stringify(status)) throw Error('Serve mappings changed. Retry setup.');
    result = await run('sudo',['-n','tailscale',...args]);
    if (!result.ok) throw Error('The Hub account needs permission to manage Tailscale Serve. Check its operator or sudo permissions and retry.');
  }
  if (!result.ok) {
    if (/permission|access denied|must be root|operation not permitted|administrator|sudo/i.test(result.err || '')) {
      const command = 'tailscale ' + args.join(' ');
      const step = process.platform === 'win32' ? 'in an administrator terminal run ' + command : 'run sudo ' + command;
      throw Object.assign(new Error('On ' + dns + ', check that HTTPS port ' + port + ' is still free in tailscale serve status, then ' + step + ' and retry setup.'), {code:'SERVE_PERMISSION'});
    }
    throw new Error('Cannot publish the private Tailscale Serve route for ' + name + ' on ' + dns);
  }
  const after = await inspect();
  if (!after.url) throw new Error('Published service failed Tailscale Serve verification');
  return after.url;
}

export function sameAccountLogin(status, peer) {
  const self = status?.Self;
  if (!self?.UserID || self.Tags?.length || status.BackendState !== 'Running') return null;
  const from = Object.values(status.Peer || {}).find(p =>
    (p.DNSName || p.HostName || '').split('.')[0].toLowerCase() === peer);
  if (!from || from.Tags?.length || from.UserID !== self.UserID) return null;
  const login = status.User?.[self.UserID]?.LoginName;
  return typeof login === 'string' && login.includes('@') ? login : null;
}
