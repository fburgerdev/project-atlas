// Hestia already gates turns, syncs its own threads and keeps a local proxy.
// Address only the local controller and let it choose its configured remote.
export async function hestiaHandover({config, device, devices, request = fetch}) {
  if (!config?.remote) return null;
  const port = config.port ?? 4317;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid Hestia port');
  const url = 'http://127.0.0.1:' + port + '/';
  const remote = String(config.remote).trim().replace(/\/+$/, '');
  const host = new URL(remote).hostname.toLowerCase();
  const match = devices.find(d => !d.self && [d.dns,d.ip,d.id].includes(host));
  const peer = match?.id || host;
  if (!peer || peer === device || ['localhost','127.0.0.1','[::1]'].includes(host)) return null;
  async function link(choice) {
    const response = await request(url + 'api/link', {
      redirect:'error', signal:AbortSignal.timeout(2500),
      ...(choice && {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({choice})}),
    });
    if (!response.ok) throw Error('Cannot reach local Hestia');
    const state = await response.json();
    if (!state.enabled || state.remote !== remote || !['local','remote'].includes(state.active))
      throw Error('Hestia connection changed');
    return state;
  }
  const state = await link();
  const owner = state.active === 'local' ? device : peer;
  const busy = state.switching || state.choice !== state.active;
  return {
    owner,
    status:{prepared:true, url, peers:[peer], progress:busy ? state.step || 'Switching devices' : '',
      notice:state.note, note:'Hestia waits for active work and syncs conversations with its configured peer.'},
    async move({target, acquire}) {
      if (busy || (acquire ? owner !== peer || acquire !== peer : owner !== device || target !== peer))
        throw Error('Hestia handover has changed');
      const result = await link(acquire ? 'local' : 'remote');
      return {accepted:true, step:result.step};
    },
  };
}
