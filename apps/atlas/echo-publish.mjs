import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const exec = promisify(execFile);
const defaultRepo = 'fburgerdev/atlas-echo';

async function privateDestination(repo) {
  const { stdout } = await exec('gh', ['api', '--hostname', 'github.com', 'repos/' + repo], { timeout: 30_000 });
  const info = JSON.parse(stdout);
  if (info.full_name !== repo || info.visibility !== 'private' || info.default_branch !== 'main') {
    throw new Error('Echo requires private github.com/' + repo + ' with default branch main');
  }
}

// Renderer output alone defines the tree. Reject links and Git control files before passing it to Git.
async function countFiles(dir) {
  let count = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (/^\.git/i.test(entry.name) || entry.isSymbolicLink()) throw new Error('invalid path in Echo snapshot');
    if (entry.isDirectory()) count += await countFiles(path.join(dir, entry.name));
    else if (entry.isFile()) count++;
    else throw new Error('invalid file in Echo snapshot');
  }
  return count;
}

export async function publishEcho(render, { repo = defaultRepo, remote, validate, cacheDir } = {}) {
  if (path.isAbsolute(repo)) remote = repo;
  if (remote === undefined) {
    if (!/^[\w-]+\/[\w-][\w.-]*$/.test(repo) || validate) throw new Error('invalid Echo destination');
    remote = 'https://github.com/' + repo + '.git';
    validate = () => privateDestination(repo);
  } else {
    if (!path.isAbsolute(remote)) throw new Error('invalid Echo destination');
    validate ??= async () => {
      const { stdout } = await exec('git', ['-C', remote, 'rev-parse', '--is-bare-repository']);
      if (stdout.trim() !== 'true') throw new Error('Echo needs a bare repository');
    };
  }
  await validate();
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-echo-'));
  const output = path.join(temp, 'output');
  const git = async (...args) => {
    const { stdout } = await exec('git', ['-c', 'core.longpaths=true', '-c', 'user.name=Atlas',
      '-c', 'user.email=atlas@localhost', '-c', 'commit.gpgSign=false', '-c', 'http.followRedirects=false', ...args], {
      cwd: output, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_INDEX_FILE: path.join(temp, 'index') },
    });
    return stdout.trim();
  };
  try {
    await fs.mkdir(output);
    const repoDir = cacheDir || path.join(temp, 'repo.git');
    await git('init', '--bare', repoDir);
    // A fresh index per attempt. Readers only follow the published ref in the local object store.
    const g = (...args) => git('--git-dir=' + repoDir, '--work-tree=' + output, ...args);
    await g('config', '--local', 'remote.origin.url', remote);
    // Both insteadOf and pushInsteadOf can change the destination without changing the configured URL.
    if (await g('remote', 'get-url', 'origin') !== remote || await g('remote', 'get-url', '--push', 'origin') !== remote) {
      throw new Error('Echo destination rewritten by git configuration');
    }
    const refs = await g('ls-remote', '--heads', 'origin', 'refs/heads/main');
    let parent;
    if (refs) {
      const shallow = await g('rev-parse', '--is-shallow-repository') === 'true';
      await g('fetch', ...(shallow ? ['--unshallow'] : []), '--no-tags', 'origin', 'refs/heads/main');
      parent = await g('rev-parse', 'FETCH_HEAD');
    }
    await render(output);
    if (!(await countFiles(output))) throw new Error('empty Echo snapshot');
    await g('add', '--force', '--all', '--', '.');
    const tree = await g('write-tree');
    if (parent && tree === await g('rev-parse', parent + '^{tree}')) {
      if (cacheDir) await g('update-ref', 'refs/echo/published', parent);
      return { same: true, sha: parent };
    }
    const sha = await g('commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Refresh Atlas Echo');
    await validate();
    await g('push', 'origin', sha + ':refs/heads/main');
    if (cacheDir) await g('update-ref', 'refs/echo/published', sha);
    return { same: false, sha };
  } finally {
    // Windows can briefly retain handles after Git exits. A cleanup
    // failure must not mask a failed push or invalidate a confirmed one.
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
      .catch(error => console.warn('Echo temporary directory cleanup failed:', error.code));
  }
}

export async function echoRevision(cacheDir) {
  try { return (await exec('git', ['--git-dir=' + cacheDir, 'rev-parse', '--verify', 'refs/echo/published'])).stdout.trim(); }
  catch { throw Object.assign(new Error('Echo has no published snapshot yet'), { statusCode: 503 }); }
}

export async function publishedEcho(cacheDir, file) {
  const git = async (...args) => (await exec('git', ['--git-dir=' + cacheDir, ...args], {
    encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
  })).stdout;
  const missing = (message, statusCode) => Object.assign(new Error(message), { statusCode });
  const sha = await echoRevision(cacheDir);
  const safe = name => /\.md$/i.test(name) && !/[\\:\x00-\x1f]/.test(name)
    && name.split('/').every(part => part && part !== '.' && part !== '..' && !/^\.git/i.test(part));
  if (file !== undefined && !safe(file)) throw missing('invalid Markdown path', 400);
  if (file !== undefined) {
    let text;
    try { text = await git('cat-file', 'blob', sha + ':' + file); }
    catch { throw missing('file unavailable in published Echo', 404); }
    return { sha, path: file, text };
  }
  const files = (await git('ls-tree', '-rz', '--name-only', sha)).split('\0').filter(safe);
  return { sha, files };
}
