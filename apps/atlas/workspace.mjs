import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const git = promisify(execFile);

// Never send credentials embedded in remote URLs to the browser.
function repoName(value) {
  if (!value) return null;
  if (/^[\w.-]+\/[\w.-]+$/.test(value)) return value.replace(/\.git$/, '');
  const ssh = /^git@github\.com:([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(value);
  if (ssh) return ssh[1];
  try {
    const url = new URL(value);
    if (url.hostname.toLowerCase() !== 'github.com') return null;
    return /^\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url.pathname)?.[1] || null;
  } catch { return null; }
}

async function mapping(folder, expected) {
  const local = folder && path.resolve(folder);
  let origin = null;
  if (local) {
    try {
      const result = await git('git', ['-C', local, 'remote', 'get-url', 'origin'], { windowsHide: true, timeout: 5000 });
      origin = repoName(result.stdout.trim());
    } catch { /* local-only folder */ }
  }
  const configured = repoName(expected);
  return { folder: local || null, configured, origin,
    mismatch: !!(configured && origin && configured.toLowerCase() !== origin.toLowerCase()) };
}

export async function identity({ name, root, port, app, data, echo, appRepo, dataRepo, echoRepo, serverFolder }) {
  const [App, Data, MnemoEcho] = await Promise.all([mapping(app, appRepo), mapping(data, dataRepo), mapping(echo, echoRepo)]);
  return { name, root: path.resolve(root), port, serverFolder, repositories: { App, Data, 'Mnemo Echo': MnemoEcho } };
}

export function portFor(manifest, name, workspace) {
  const port = workspace?.ports?.[name] ?? manifest.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port for ' + name);
  return port;
}

export function belongsToWorkspace(registry, key) {
  return { ...registry, apps: registry.apps.map(a => ({ ...a, installs: (a.installs || []).filter(i => (i.workspace || '') === key) })) };
}
