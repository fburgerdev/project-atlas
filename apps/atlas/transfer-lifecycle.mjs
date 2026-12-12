import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';

import { contractFor, lifecycleFor } from './transfer-contracts.mjs';

export function transferReason(name, manifest, env = process.env, nodeVersion = process.versions.node) {
  const contract = contractFor(name);
  if (!contract) return 'No verified drain and complete app data scope for ' + name;
  const label = manifest?.name || name;
  if (name === 'lyra' || name === 'ktesios') {
    const [major, minor] = nodeVersion.split('.').map(Number);
    const sqlite = major > 22 || (major === 22 && minor >= 13);
    const linuxLock = name === 'ktesios' && major >= 20 && process.platform === 'linux' && fs.existsSync('/usr/bin/flock');
    if (!sqlite && !linuxLock) return label + ' requires Node 22.13 or later with node:sqlite' +
      (name === 'ktesios' && process.platform === 'linux' ? ' or Node 20+ with /usr/bin/flock' : '') + '. Found Node ' + nodeVersion;
  }
  if (manifest?.transfer?.lifecycle !== lifecycleFor(name) || manifest.transfer.data !== 'apps/' + name ||
      manifest.local?.dataEnv !== contract.dataEnv ||
      JSON.stringify(manifest.local?.start) !== JSON.stringify(['node', contract.entry || 'server.mjs']) ||
      (contract.publication && manifest.health !== '/api/health'))
    return label + ' requires the runner-managed IPC lifecycle';
  if (name === 'athena' && (env.ATHENA_WORKFLOWS || manifest.env?.ATHENA_WORKFLOWS || manifest.local.env?.ATHENA_WORKFLOWS))
    return 'Athena has an external workflow directory';
  if ([manifest.env, manifest.local.env].some(extra => extra &&
      ('ATLAS_APP_DATA' in extra || (contract.dataEnv && contract.dataEnv in extra))))
    return label + ' overrides its scoped data folder';
  if (process.platform === 'linux' && fs.existsSync(path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd/user/app-' + name + '.service')))
    return label + ' has an independent systemd service';
  return null;
}

// A directory is an atomic deny marker. A crash before the separate drain receipt leaves it denied.
export function transferFences(root) {
  function dir(name) {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Invalid app name');
    return path.join(root, name);
  }
  function has(file) {
    try { fs.lstatSync(file); return true; }
    catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  }
  return {
    held: name => has(dir(name)),
    hold(name) { fs.mkdirSync(dir(name), { recursive: true }); },
    drained: name => has(path.join(dir(name), 'drained')),
    finish(name) { fs.writeFileSync(path.join(dir(name), 'drained'), '', { flush: true }); },
    release(name) {
      fs.unlinkSync(path.join(dir(name), 'drained'));
      fs.rmdirSync(dir(name));
    },
  };
}

export async function assertPortFree(port) {
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', () => reject(new Error('App port is held outside the runner or unavailable')));
    probe.listen(port, '127.0.0.1', () => probe.close(resolve));
  });
}

export function drainChild(child, timeout = 120000) {
  return new Promise((resolve, reject) => {
    let acknowledged = false;
    const message = msg => { if (msg?.atlas === 'drained') acknowledged = true; };
    const exit = code => finish(code === 0 && acknowledged ? null : new Error('App exited without a clean drain receipt'));
    const timer = setTimeout(() => finish(new Error('Timed out waiting for app drain and exit')), timeout);
    function finish(err) {
      clearTimeout(timer);
      child.off('message', message);
      child.off('exit', exit);
      if (err) reject(err);
      else resolve();
    }
    child.on('message', message);
    child.once('exit', exit);
    try { child.send({ atlas: 'drain' }, err => { if (err) finish(err); }); }
    catch (err) { finish(err); }
  });
}
