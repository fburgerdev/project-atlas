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

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { assertPortFree } from './transfer-lifecycle.mjs';

// Prove the loopback process reads the very profile we are about to
// snapshot. Never kill a process based on a port number or a saved PID.
export async function desktopHestia(dir, port, stop) {
  const marker = dir + '.atlas-managed';
  let receipt;
  if (stop) {
    try { receipt = JSON.parse(await fs.readFile(marker,'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (receipt && receipt.stop !== stop) throw Error('Hestia is already managed');
  }
  if (!receipt) {
    const challenge = randomUUID(), proof = randomUUID();
    const file = dir + '.atlas-request-' + challenge;
    await fs.writeFile(file,proof,{flag:'wx',mode:0o600});
    try {
      const result = await fetch('http://127.0.0.1:' + port + '/api/atlas-handover',{
        method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',
        signal:AbortSignal.timeout(5000),body:JSON.stringify({challenge,stop}),
      }).catch(() => null);
      const body = await result?.json().catch(() => null);
      if (result?.status === 409 && body?.error) throw Error(body.error);
      if (!result?.ok || body?.proof !== proof) throw Error('Update and restart Hestia on this device before handing it over');
      if (!stop) return;
      receipt = JSON.parse(await fs.readFile(marker,'utf8'));
      if (receipt.stop !== stop || receipt.pid !== body.pid) throw Error('Hestia stop receipt mismatch');
    } finally { await fs.unlink(file); }
  }
  if (!Number.isSafeInteger(receipt.pid) || receipt.pid <= 0) throw Error('Invalid Hestia stop receipt');
  for (let i=0; i<100; i++) {
    try { process.kill(receipt.pid,0); }
    catch (error) { if (error.code === 'ESRCH') return assertPortFree(port); throw error; }
    await delay(50);
  }
  throw Error('Waiting for Hestia to exit');
}
