import { gzip, gunzip } from 'node:zlib';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { appRuntimeFolder } from './app-runtime.mjs';
import { promisify } from 'node:util';
import { checkpointFolder, contractFor, supportsTransferData } from './transfer-contracts.mjs';
export { supportsTransferData } from './transfer-contracts.mjs';
import { inspect } from './guard.mjs';

const exec = promisify(execFile);
const limit = 16 << 20;
const maxBytes = app => contractFor(app).maxBytes || limit;

// Hestia has thousands of text files. Pack them before age encryption, and
// bound both the expanded payload and the final Git blob. Keep v1 readable.
async function pack(app, files) {
  if (!contractFor(app).privateProfile && !contractFor(app).compressed) return {version:1,app,files};
  const text = Object.fromEntries(Object.entries(files).map(([name,value]) => {
    const raw = Buffer.from(value,'base64');
    const decoded = raw.toString('utf8');
    if (!raw.equals(Buffer.from(decoded))) throw Error('Expected UTF-8 conversation data');
    return [name,decoded];
  }));
  const encoded = JSON.stringify(text);
  if (Buffer.byteLength(encoded) > maxBytes(app)*2) throw Error('Conversation archive too large');
  const bytes = await promisify(gzip)(encoded);
  if (bytes.length > 48 << 20) throw Error('Compressed conversation archive too large');
  return {version:2,app,archive:bytes.toString('base64')};
}
async function unpack(app, payload) {
  if (payload.app !== app) throw Error('Unexpected app snapshot');
  if (payload.version === 1) return payload.files;
  if (payload.version !== 2 || (!contractFor(app).privateProfile && !contractFor(app).compressed)) throw Error('Unknown snapshot version');
  const raw = await promisify(gunzip)(Buffer.from(payload.archive,'base64'),{maxOutputLength:maxBytes(app)*2});
  const text = JSON.parse(raw.toString('utf8'));
  if (!text || typeof text !== 'object' || Array.isArray(text)) throw Error('Invalid conversation archive');
  return Object.fromEntries(Object.entries(text).map(([name,value]) => {
    if (typeof value !== 'string') throw Error('Invalid conversation data');
    return [name,Buffer.from(value).toString('base64')];
  }));
}
// A snapshot can originate on another OS. Validate every segment before
// creating nested folders, even for authenticated, encrypted input.
function portable(rel) {
  return rel.split('/').every(part => part && !/^[.]|[ .]$|[<>:"\\|?*\x00-\x1f]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part));
}

function checkFile(app, rel, bytes) {
  if (!portable(rel) || !contractFor(app).files?.test(rel)) {
    throw new Error('Unrecognised ' + app + ' storage layout');
  }
  if (bytes.length > limit || bytes.includes(0)) throw new Error('Invalid app data');
  try { if (rel.endsWith('.json')) JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error('Invalid JSON in ' + rel); }
  const reason = inspect(rel, { size: Math.min(bytes.length, 2_000_000), read: () => bytes });
  if (reason) throw new Error('App data guard blocked ' + rel);
}
async function snapshot(app, dir, pendingFiles = {}) {
  const contract = contractFor(app);
  const files = {};
  let size = 0;
  async function walk(rel) {
    const folder = path.join(dir, rel);
    if (!(await fs.lstat(folder)).isDirectory()) throw new Error('Linked app storage');
    for (const e of await fs.readdir(folder, { withFileTypes: true })) {
      const file = rel ? rel + '/' + e.name : e.name;
      // Traffic history belongs to this device. A live preflight can also
      // observe the inspector's temporary file during an atomic replacement.
      if (file==='AGENT.md' || file==='Agent') continue;
      if (e.isDirectory() && checkpointFolder(app,file)) continue;
      if (e.isDirectory() && (file === contract.localDirectory || contract.localDirectories?.test(file))) continue;
      if (e.isFile() && contract.localFiles?.test(file)) continue;
      if (e.isFile() &&
          /^inspector-exchanges\.json(?:\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?:\.tmp)?)?$/.test(file)) continue;
      if (e.isFile() && file.endsWith('.atlas-transfer.tmp') &&
          Object.hasOwn(pendingFiles, file.slice(0, -'.atlas-transfer.tmp'.length))) {
        await fs.unlink(path.join(dir, file));
        continue;
      }
      if (e.isDirectory() && portable(file) && contract.directories?.test(file)) {
        await walk(file);
        continue;
      }
      if (contract.privateProfile && !contract.files.test(file) && !contract.directories.test(file)) continue;
      if (!e.isFile() || !contract.files?.test(file)) throw new Error('Unrecognised ' + app + ' storage layout at ' + file);
      const location = path.join(dir, file);
      const info = await fs.lstat(location);
      if (!info.isFile() || info.nlink !== 1 || (size += info.size) > maxBytes(app)) throw new Error('Unsupported app data file');
      const bytes = await fs.readFile(location);
      checkFile(app, file, bytes);
      files[file] = bytes.toString('base64');
    }
  }
  await walk('');
  return files;
}
function hashes(files) {
  return Object.fromEntries(Object.keys(files).sort().map(k => [k, createHash('sha256').update(files[k]).digest('hex')]));
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
async function atomic(file, data, tmp = file + '.' + randomUUID() + '.tmp') {
  try {
    await fs.writeFile(tmp, data, { mode: 0o600, flag: 'wx', flush: true });
    await fs.rename(tmp, file);
  } finally { await fs.rm(tmp, { force: true }); }
}

// Pass the runner's actual dataFor, private stateDir, the initialised Atlas secrets service,
// and the data-home queue as withExclusive. Hold the runner stopped across publish/receive.
export function createTransferData({ repo, stateDir, dataFor, secrets, withExclusive = fn => fn() }) {
  const remote = /^[\w.-]+\/[\w.-]+$/.test(repo) ? 'https://github.com/' + repo + '.git' : repo;
  let queue = Promise.resolve();
  function run(app, fn, seed = true) {
    const work = queue.then(() => withExclusive(async () => {
      if (!supportsTransferData(app)) throw new Error('Unsupported app data contract');
      if (!remote || (!path.isAbsolute(remote) && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(remote))) throw new Error('No supported app data remote');
      if (!secrets || secrets.state?.available === false) throw new Error('Transfer encryption unavailable');
      const dir = path.resolve(appRuntimeFolder(path.dirname(stateDir), app, dataFor, {seed}));
      if (app === 'athena' && process.env.ATHENA_WORKFLOWS &&
          path.resolve(process.env.ATHENA_WORKFLOWS) !== path.join(dir, 'workflows')) throw new Error('External Athena workflows require their own storage adapter');
      await fs.mkdir(dir, { recursive: true });
      if (path.relative(await fs.realpath(dir), dir)) throw new Error('Linked app storage');
      await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
      const receipt = path.join(stateDir, app + '.json');
      const saved = await fs.readFile(receipt, 'utf8').then(JSON.parse).catch(err => {
        if (err.code === 'ENOENT') return { revision: null, hashes: {} };
        throw err;
      });
      const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-transfer-'));
      // Service wrappers sometimes inherit repository overrides. All Git operations must
      // use the disposable checkout and its index, even when Atlas was started from a Git hook.
      const env = {...process.env, GIT_TERMINAL_PROMPT: '0'};
      for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
        'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_SHALLOW_FILE']) delete env[key];
      async function git(...args) {
        try {
          const { stdout } = await exec('git', ['-c', 'user.name=Atlas', '-c', 'user.email=atlas@localhost',
            '-c', 'core.autocrlf=false', ...args], { cwd: tmp, windowsHide: true, timeout: 120000, maxBuffer: 96 << 20,
            env });
          return stdout.trim();
        } catch { throw new Error('Transfer git ' + args[0] + ' failed'); }
      }
      const ref = 'refs/heads/atlas-transfer/' + app;
      const head = async () => {
        const ls = await git('ls-remote', '--refs', remote, ref);
        if (!ls) return null;
        const [rev, name] = ls.split('\t');
        if (!/^[a-f0-9]{40}$/.test(rev) || name !== ref) throw new Error('Invalid transfer ref');
        return rev;
      };
      try {
        await git('init', '-q');
        const revision = await head();
        let other = {};
        if (revision) {
          await git('fetch', '-q', '--no-tags', remote, ref);
          if (await git('rev-parse', 'FETCH_HEAD') !== revision) throw new Error('Remote transfer head changed');
          if (saved.revision && saved.revision !== revision) {
            try { await git('merge-base', '--is-ancestor', saved.revision, revision); }
            catch { throw new Error('Remote transfer history diverged'); }
          }
          const tree = await git('ls-tree', revision);
          if (!/^100644 blob [a-f0-9]{40}\tstate\.age$/.test(tree)) throw new Error('Invalid transfer tree');
          const payload = await secrets.decrypt(await git('show', revision + ':state.age'));
          other = await unpack(app,payload);
          if (!other || Array.isArray(other) || typeof other !== 'object') throw new Error('Invalid transfer snapshot');
          let total = 0;
          for (const [k,v] of Object.entries(other)) {
            const bytes = Buffer.from(v, 'base64');
            if (bytes.toString('base64') !== v || (total += bytes.length) > maxBytes(app)) throw new Error('Invalid transfer file');
            checkFile(app, k, bytes);
          }
        }
        const files = await snapshot(app, dir, saved.pending === revision ? other : {});
        return await fn({ dir, files, local: hashes(files), other, incoming: hashes(other), saved, receipt, revision, git, tmp, ref, head });
      } finally { await fs.rm(tmp, { recursive: true, force: true }); }
    }));
    queue = work.catch(() => {});
    return work;
  }
  function checkTarget({saved, local, incoming, revision}) {
    if (same(local, incoming) || same(local, saved.hashes)) return;
    if (saved.pending === revision && Object.keys({...local, ...incoming, ...saved.hashes}).every(k =>
      local[k] === incoming[k] || local[k] === saved.hashes[k])) return;
    throw new Error('Destination app data has local changes');
  }
  return {
    preflight(app, { role = 'source' } = {}) {
      return run(app, async ctx => {
        if (role === 'target' || role === 'destination') checkTarget(ctx);
        else if (role !== 'source') throw new Error('Unknown transfer role');
        else if (ctx.saved.pending || (ctx.revision !== ctx.saved.revision && (!ctx.revision || !same(ctx.local, ctx.incoming)))) throw new Error('Source app data conflicts with remote transfer');
        else if (ctx.revision !== ctx.saved.revision) await atomic(ctx.receipt, JSON.stringify({revision: ctx.revision, hashes: ctx.local}));
        if (role === 'source') {
          if (contractFor(app).privateProfile || contractFor(app).compressed) await pack(app,ctx.files);
          const tree = await ctx.git('write-tree');
          const probe = await ctx.git('commit-tree', tree, ...(ctx.revision ? ['-p', ctx.revision] : []), '-m', 'Check transfer access');
          await ctx.git('push', '--dry-run', remote, probe + ':' + ctx.ref);
        }
        if (!ctx.revision) await secrets.decrypt(await secrets.encrypt({app, version: 1, files: {}}));
        return {revision: ctx.revision};
      }, role === 'source');
    },
    publish(app, expectedRevision) {
      return run(app, async ({files, local, incoming, saved, receipt, revision, git, tmp, ref, head}) => {
        let next = revision;
        if (expectedRevision === undefined || saved.pending) throw new Error('Source preflight required');
        if (!revision || !same(local, incoming)) {
          if (revision !== expectedRevision || revision !== saved.revision) throw new Error('Remote transfer head changed');
          const encrypted = await secrets.encrypt(await pack(app,files));
          if (!encrypted.startsWith('-----BEGIN AGE ENCRYPTED FILE-----')) throw new Error('Expected armoured age snapshot');
          await fs.writeFile(path.join(tmp, 'state.age'), encrypted);
          await git('add', '--', 'state.age');
          const tree = await git('write-tree');
          next = await git('commit-tree', tree, ...(revision ? ['-p', revision] : []), '-m', 'Transfer ' + app);
          await git('push', '--force-with-lease=' + ref + ':' + (revision || ''), remote, next + ':' + ref);
        }
        if (await head() !== next) throw new Error('Remote did not retain the published revision');
        await atomic(receipt, JSON.stringify({ revision: next, hashes: local }));
        return {revision: next};
      });
    },
    receive(app, expectedRevision) {
      return run(app, async ctx => {
        const {dir, other, saved, local, incoming, revision, receipt, head} = ctx;
        if (!revision || expectedRevision !== revision) throw new Error('Required transfer revision is not the remote head');
        checkTarget(ctx);
        if (!same(local, incoming)) {
          await atomic(receipt, JSON.stringify({...saved, pending: revision}));
          for (const k of Object.keys({...local, ...incoming})) {
            if (local[k] === incoming[k]) continue;
            const location = path.join(dir, k);
            if (!(k in incoming)) await fs.unlink(location);
            else {
              await fs.mkdir(path.dirname(location), { recursive: true });
              await atomic(location, Buffer.from(other[k], 'base64'), location + '.atlas-transfer.tmp');
            }
          }
        }
        if (!same(hashes(await snapshot(app, dir)), incoming) || await head() !== revision) throw new Error('Received data verification failed');
        await atomic(receipt, JSON.stringify({revision, hashes: incoming}));
        return {revision};
      });
    },
  };
}
