import path from 'node:path';
import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';

// Return only owner/name. Remotes may contain credentials, query strings,
// local paths or host aliases. None of those belong in a dashboard link.
export function githubName(remote) {
  let name = String(remote || '').trim();
  if (/^https:\/\//i.test(name)) {
    try {
      const url = new URL(name);
      if (url.host !== 'github.com') return '';
      name = url.pathname.slice(1);
    } catch { return ''; }
  } else name = name.replace(/^(?:ssh:\/\/git@github\.com\/|git@github\.com:)/i,'');
  name = name.replace(/\/$/, '').replace(/\.git$/i,'');
  return /^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(name) && !name.endsWith('/.') && !name.endsWith('/..') ? name : '';
}

export function desktopOpener(platform = process.platform, env = process.env) {
  if (platform === 'win32') return path.win32.join(env.SystemRoot || 'C:\\Windows','explorer.exe');
  if (platform === 'darwin') return '/usr/bin/open';
  if (platform === 'linux' && (env.DISPLAY || env.WAYLAND_DISPLAY)) return 'xdg-open';
  return '';
}

export function repositoryLocations({ folders, remotes, run, opener = desktopOpener(), launch = spawn }) {
  const keys = ['app','data','echo'];
  async function inspect(id) {
    const folder = folders[id] ? path.resolve(folders[id]) : '';
    const bare = id === 'echo';
    const result = {folder, bare, available:false, github:githubName(remotes[id]), revision:''};
    if (!folder) return result;
    const metadata = bare ? folder : path.join(folder,'.git');
    if (!await stat(metadata).catch(() => null)) return result;
    const git = async (...args) => {
      const res = await run('git',['-C',folder,...args],5000);
      return res.ok ? res.out.trim() : '';
    };
    if (await git('rev-parse','--is-bare-repository') !== String(bare)) return result;
    const [remote,revision] = await Promise.all([
      git('config','--local','--get','remote.origin.url'),
      git('rev-parse','--verify',bare ? 'refs/echo/published' : 'HEAD'),
    ]);
    result.available = true;
    if (remote) result.github = githubName(remote);
    if (/^[0-9a-f]{40,64}$/.test(revision)) result.revision = revision;
    return result;
  }
  async function list() {
    return Object.fromEntries(await Promise.all(keys.map(async id => [id,await inspect(id)])));
  }
  async function open(id) {
    if (!opener || !keys.includes(id)) return false;
    const repo = await inspect(id);
    if (!repo.available) return false;
    // The client chooses a workspace role, never a path or command.
    const child = launch(opener,[repo.folder],{detached:true,stdio:'ignore',shell:false});
    await new Promise((resolve,reject) => child.once('spawn',resolve).once('error',reject));
    child.unref();
    return true;
  }
  return {list,open,canOpen:!!opener};
}
