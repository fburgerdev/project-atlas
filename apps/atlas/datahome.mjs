// The data home: one clone of data-project-atlas on the server, a folder per app, and Atlas as the only
// thing that runs git on it. Apps write plain files into apps/<app>/ and never run git.
//
// Commits (Florian, 07-12-2026: "i dont want the data repo to have 25,000 commits like last time"):
//   checkpoint  every 15 minutes, only if something changed: ONE commit on the branch `checkpoint`,
//               on top of main, replaced each time (force-push). GitHub is at most 15 minutes behind,
//               and the history does not grow.
//   day commit  main takes the checkpoint's content once a day: at the first tick of a new day (the
//               first start after midnight), and when Atlas is stopped by a shutdown or logoff.
//   named       before a restore, after a restore, on "Save now".
//   local       every checkpoint is also kept on the local ref refs/atlas/today (and the day before
//               on refs/atlas/yesterday), never pushed: a restore to any quarter hour of the last day or two.
//
// SQLite files (Lyra's music.db) are ignored by git; a consistent copy, <file>.snapshot, is made with
// VACUUM INTO before each checkpoint and is what git keeps. A restore copies it back.
//
// Atlas reconciles main before checkpointing or importing vault commits. Conflicting
// edits stay on their original sides and the affected paths are reported.

import { execFile } from 'node:child_process';
import { promises as fs, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createMirror } from './mirror.mjs';
import { makeCheck, TEXT_LIMIT } from './guard.mjs';
import { createAppPublication, ownershipPath, protectedPaths } from './app-publication.mjs';
import { randomUUID } from 'node:crypto';
import { publicationQueue } from './app-publication-queue.mjs';

export const APP_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const SHA = /^[0-9a-f]{7,40}$/;
export const IGNORE = [
  '# Written by Atlas. What an app can rebuild stays out of git.',
  '*.db', '*.db-wal', '*.db-shm', '*.sqlite', '*.sqlite-wal', '*.sqlite-shm',
  '*.tmp', '*.log', 'logs/', 'cache/', '.cache/', 'node_modules/',
  '# Secrets an app keeps beside its data (the Spotify login of Lyra) stay on this machine.',
  '*.local.json',
  '# Linked-device logins (Hermes keeps its WhatsApp keys in whatsapp-auth/).',
  '*-auth/',
  '',
].join('\n');

export function git(cwd, args, { timeout = 120000, input, env = process.env, binary = false } = {}) {
  return new Promise((resolve) => {
    const child = execFile('git', args, { cwd, timeout, env, encoding: binary ? 'buffer' : 'utf8', windowsHide: true, maxBuffer: 64 << 20 }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: binary ? stdout : (stdout || '').trim(), err: String(stderr || '').trim() || String(err?.message || '') }));
    if (input !== undefined) {
      child.stdin.on('error', () => {}); // Git can exit before consuming stdin. Its exit status is authoritative.
      child.stdin.end(input);
    }
  });
}
function cmd(bin, args, timeout = 600000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, err: (stderr || '').trim() || String(err?.message || '') }));
  });
}
const isGhName = (repo) => /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo) && !existsSync(repo);

// "07-12-2026" for a Date (local time), the form the vault and the commits use.
export const dayName = (d) => `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Which apps a list of changed paths touches: apps/<app>/… and devices/<device>/<app>/….
export function appsIn(paths) {
  const out = new Set();
  for (const p of paths) {
    const parts = p.split('/');
    if (parts[0] === 'apps' && parts.length > 2) out.add(parts[1]);
    else if (parts[0] === 'devices' && parts.length > 3) out.add(parts[2]);
  }
  return [...out].sort();
}

// `mirrors`: { <app>: { from, exclude?, maxBytes? } }, folders of apps that keep their data elsewhere
// (Hestia), copied into apps/<app>/ before each stage (mirror.mjs). Such an app is not restored by
// Atlas, which cannot stop it.
export function createDataHome({ dir, repo, stateFile, device, managedLyra = false, log = () => {}, now = () => new Date(), sqlite = null, mirrors = {}, guardAllow = [], layout = false }) {
  const mirrorList = Object.entries(mirrors || {}).filter(([app, m]) => APP_NAME.test(app) && m?.from)
    .map(([app, m]) => createMirror({ app, from: m.from, to: path.join(dir, 'apps', app), exclude: m.exclude, maxBytes: m.maxBytes, portable:m.portable, enabled:m.enabled, log }));
  let homeError = null, checkpointError = null, syncError = null;
  const status = {
    on: true, repo, dir, ready: false,
    get error() { return [homeError, checkpointError, syncError, ...Object.values(state.failedPushes || {}).map(f => f.error)].filter(Boolean).join('\n') || null; },
    set error(value) { homeError = value; },
    lastCheckpoint: null, lastPush: null, lastDayCommit: null, pending: false, apps: [],
    mirrors: Object.fromEntries(mirrorList.map((m) => [m.app, m.status])),
    guard: { blocked: [], checkedAt: null },
  };
  let state = { day: null, lastTree: null };
  try { state = { ...state, ...JSON.parse(readFileSync(stateFile, 'utf8')) }; } catch {}
  const saveState = () => { try { writeFileSync(stateFile, JSON.stringify(state, null, 2)); } catch (e) { log('data: state', e.message); } };
  status.guard.blocked = state.blocked || [];
  status.pending = Object.keys(state.failedPushes || {}).length > 0;
  Object.assign(status, { lastCheckpoint: state.lastCheckpoint || null, lastPush: state.lastPush || null, lastDayCommit: state.lastDayCommit || null });

  let queue = Promise.resolve();
  const serial = (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };
  const ident = ['-c', 'user.name=Atlas', '-c', 'user.email=atlas@localhost', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false'];
  const g = (args, opts) => git(dir, args, opts);

  async function rev(ref) { const r = await g(['rev-parse', '-q', '--verify', ref + '^{commit}']); return r.ok ? r.out : null; }
  async function treeOf(ref) { const r = await g(['rev-parse', '-q', '--verify', ref + '^{tree}']); return r.ok ? r.out : null; }

  const authority = createAppPublication({ dir, device });
  status.publication = {localRevision:null,publishedRevision:null,pending:false,error:null};
  const pending = publicationQueue({
    directory:path.join(path.dirname(stateFile),'pending-lyra-publication'),
    publish:authority.publish,status:status.publication,
  });
  let guarded = managedLyra;
  function observe(record) {
    if (record) {
      guarded = true;
      status.publication.publishedRevision = record.revision;
    }
    return record;
  }
  const publication = {
    ...authority,
    read:app => authority.read(app).then(observe),
    bootstrap:input => authority.bootstrap(input).then(observe),
    publish:input => pending.publish(input).then(observe),
    release:input => authority.release(input).then(observe),
    retryPending:() => pending.retry().then(observe),
  };
  const ordinary = ['.', ...protectedPaths.map(p => ':(exclude)' + p)];
  async function isManaged(ref) { return (await g(['cat-file','-e',ref + ':' + ownershipPath])).ok; }
  async function checked(args, opts) {
    const result = await g(args,opts);
    if (!result.ok) throw Error('git ' + args[0] + ': ' + result.err);
    return result.out;
  }
  // Compose trees through a private index. Neither the live DB nor its index
  // entry is checked out, even while the director fast-forwards its clone.
  async function overlay(base, protectedRef) {
    const index = path.join(dir,'.git','atlas-index-' + randomUUID());
    const opts = {env:{...process.env,GIT_INDEX_FILE:index}};
    try {
      await checked(['read-tree',base],opts);
      await checked(['rm','-qrf','--cached','--ignore-unmatch','--',...protectedPaths],opts);
      const entries = await checked(['ls-tree','-r','-z',protectedRef,'--',...protectedPaths]);
      if (entries) await checked(['update-index','-z','--index-info'],{...opts,input:entries});
      return await checked(['write-tree'],opts);
    } finally { await fs.rm(index,{force:true}); }
  }
  async function ordinaryChanges(base, remote) {
    return checked(['diff','--name-only',base,remote,'--',...ordinary]);
  }
  async function advance(remote) {
    const before = await rev('HEAD');
    guarded ||= await isManaged(remote);
    if (!guarded) {
      await checked(['read-tree','-m','-u',before,remote]);
      await checked(['update-ref','HEAD',remote,before]);
      return;
    }
    // When only Lyra advanced, leave both the ordinary index and working
    // files alone. A running app may already have written since the last tick.
    if (await ordinaryChanges(before,remote)) {
      const next = await overlay(remote,before);
      await checked(['read-tree','-m','-u',before,next]);
    }
    await checked(['update-ref','HEAD',remote,before]);
    await checked(['reset','-q',remote,'--',...protectedPaths]);
  }

  function markMainPending() {
    status.pending = true;
    state.failedPushes ||= {};
    if (state.failedPushes['refs/heads/main']) return;
    state.failedPushes['refs/heads/main'] = {source:'HEAD',error:'Atlas data awaits publication'};
    saveState();
  }

  async function reconcileMain({ required = false } = {}) {
    const fetched = await g(['fetch','-q','--no-tags','origin','+refs/heads/main:refs/remotes/origin/main']);
    if (!fetched.ok) {
      if (required) throw Error('Could not fetch shared main: ' + fetched.err);
      return;
    }
    const head = await rev('HEAD');
    const remote = await rev('origin/main');
    guarded ||= await isManaged(remote);
    try {
      if ((await g(['merge-base','--is-ancestor',remote,head])).ok) {
        if (head !== remote) markMainPending();
        syncError = null;
        return;
      }
      if ((await g(['merge-base','--is-ancestor',head,remote])).ok) {
        await advance(remote);
        syncError = null;
        return;
      }
      let left = head, right = remote;
      if (guarded) {
        // Compare ordinary data only. The published Lyra owner supplies the
        // managed paths, regardless of which snapshots the two sides carry.
        const base = await checked(['merge-base',head,remote]);
        left = await commitTree(await overlay(head,base),head,'Atlas merge input');
        right = await commitTree(await overlay(remote,base),remote,'Atlas merge input');
      }
      const merged = await g(['merge-tree','--write-tree','--name-only',left,right]);
      if (!merged.ok) {
        const details = merged.out.split('\n').slice(1).filter(Boolean).join('\n');
        throw Error(details || merged.err || 'The histories could not be merged');
      }
      const tree = guarded ? await overlay(merged.out,remote) : merged.out;
      const point = await commitTree(tree,head,'Reconcile Atlas data with shared main',remote);
      await advance(point);
      syncError = null;
      markMainPending();
    } catch (error) {
      syncError = 'Could not reconcile GitHub data: ' + error.message;
      throw Error(syncError);
    }
  }
  async function init({ standby = false } = {}) {
    if (!existsSync(path.join(dir, '.git'))) {
      await fs.mkdir(path.dirname(dir), { recursive: true });
      const r = isGhName(repo) ? await cmd('gh', ['repo', 'clone', repo, dir, '--', '-c', 'core.longpaths=true']) : await cmd('git', ['-c', 'core.longpaths=true', 'clone', '-q', repo, dir]);
      if (!r.ok) { status.error = `could not clone ${repo}: ${r.err.split('\n')[0]}`; log('data:', status.error); return false; }
      log('data: cloned', repo, 'into', dir);
    }
    guarded ||= await isManaged('HEAD') || await isManaged('origin/main');
    pending.retry().catch(error => { status.publication.error = error.message; });
    if (standby) { status.ready = true; return true; }
    await g(['config', 'core.longpaths', 'true']);
    // The Lyra owner publishes independently. Other remote edits require
    // a clean director checkout before we can fast-forward it.
    const f = await g(['fetch', '-q', 'origin']);
    if (f.ok) {
      const head = await rev('HEAD'), remote = await rev('origin/main');
      syncError = null;
      if (remote && head !== remote) {
        const behind = (await g(['merge-base', '--is-ancestor', 'HEAD', 'origin/main'])).ok;
        const ahead = (await g(['merge-base', '--is-ancestor', 'origin/main', 'HEAD'])).ok;
        const managed = await isManaged(remote);
        guarded ||= managed;
        const onlyLyra = behind && managed && !await ordinaryChanges(head,remote);
        if (behind && (onlyLyra || !await checked(['status','--porcelain','--',...(guarded ? ordinary : ['.'])]))) {
          await advance(remote);
        } else if (!ahead) {
          syncError = 'GitHub data differs from this machine. Review local changes and remote main before syncing.';
          log('data:', syncError);
        }
      }
    } else log('data: GitHub not reachable at start; working locally');
    if (!existsSync(path.join(dir, '.gitignore'))) await fs.writeFile(path.join(dir, '.gitignore'), IGNORE);
    await fs.mkdir(path.join(dir, 'apps'), { recursive: true });
    await settle();
    status.ready = true;
    status.apps = await listApps();
    return true;
  }

  // Files git tracks although .gitignore now leaves them out (a database committed before the
  // snapshots existed) stop being tracked; they stay on disk. A tracked snapshot whose live file is
  // missing (a fresh clone) becomes the live file.
  async function settle() {
    const tracked = await g(['ls-files', '-ci', '--exclude-standard', '-z']);
    const files = tracked.ok ? tracked.out.split('\0').filter(p => p && !(guarded && p.startsWith('apps/lyra/'))) : [];
    if (files.length) {
      await g(['rm', '--cached', '-q', '--', ...files]);
      log(`data: ${files.length} file(s) no longer tracked, as .gitignore says (kept on disk)`);
    }
    const snaps = await g(['ls-files', '-z', '--', '*.snapshot']);
    for (const rel of snaps.ok ? snaps.out.split('\0').filter(Boolean) : []) {
      if (guarded && rel.startsWith('apps/lyra/')) continue;
      const live = path.join(dir, rel.slice(0, -'.snapshot'.length));
      if (!existsSync(live)) { await fs.copyFile(path.join(dir, rel), live); log('data:', rel, 'restored as the live file'); }
    }
  }

  // Merges a branch from another local repo into main (the Mnemo mirror: brain, rewritten into
  // apps/mnemo). Inside the queue, so it never runs into a checkpoint. What is here is saved first.
  function mergeFrom(source, ref, message) {
    return serial(async () => {
      if (!status.ready) throw new Error('the data home is not ready');
      await reconcileMain({ required:true });
      const f = await g(['fetch', '-q', '--no-tags', source, ref], { timeout: 600000 });
      if (!f.ok) throw new Error('git fetch: ' + f.err.split('\n')[0]);
      const tip = await rev('FETCH_HEAD');
      const alreadyMerged = (await g(['merge-base','--is-ancestor',tip,'HEAD'])).ok;
      if (alreadyMerged) {
        if (state.failedPushes?.['refs/heads/main'] && await push(['HEAD:refs/heads/main']))
          await push(['--force', 'HEAD:refs/heads/checkpoint']);
        return null;
      }
      if (guarded) {
        const base = await checked(['merge-base','HEAD',tip]);
        if (await checked(['diff','--name-only',base,tip,'--',...protectedPaths]))
          throw Error('Merge source changes managed app data');
      }
      const tree = await stage();
      await commitMain(tree, `${dayName(now())}: before merging ${path.basename(source)}`);
      const m = await g([...ident, 'merge', '--no-edit', '-q', '-m', clean(message) || `merge ${ref}`, tip], { timeout: 600000 });
      if (!m.ok) { await g(['merge', '--abort']); throw new Error('the merge did not go cleanly: ' + (m.out || m.err)); }
      if (await push(['HEAD:refs/heads/main'])) await push(['--force', 'HEAD:refs/heads/checkpoint']);
      state.lastTree = await treeOf('HEAD'); saveState();
      return await rev('HEAD');
    });
  }

  async function listApps() {
    try { return (await fs.readdir(path.join(dir, 'apps'), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort(); }
    catch { return []; }
  }

  // The folder an app writes into; made on first use.
  function folderFor(app) {
    if (!APP_NAME.test(app)) throw new Error('bad app name');
    const f = path.join(dir, 'apps', app);
    mkdirSync(f, { recursive: true });
    return f;
  }

  // Consistent copies of SQLite files, made only when the file changed since its last copy.
  async function snapshotDbs(strict = false) {
    if (!sqlite && !strict) return;
    const found = [];
    const walk = async (d) => {
      let entries = [];
      try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name === '.git' || e.name === 'node_modules') continue;
        const p = path.join(d, e.name);
        if (guarded && p === path.join(dir,'apps','lyra')) continue;
        if (e.isDirectory()) await walk(p);
        else if (/\.(db|sqlite)$/.test(e.name)) found.push(p);
      }
    };
    await walk(path.join(dir, 'apps'));
    await walk(path.join(dir, 'devices'));
    if (found.length && !sqlite) throw new Error('SQLite snapshot support required for handover');
    for (const db of found) {
      const snap = db + '.snapshot';
      const mtime = async (f) => { try { return (await fs.stat(f)).mtimeMs; } catch { return 0; } };
      const changed = Math.max(await mtime(db), await mtime(db + '-wal'));
      if (changed && changed <= await mtime(snap)) continue;
      const tmp = snap + '.tmp';
      try {
        await fs.rm(tmp, { force: true });
        const conn = new sqlite.DatabaseSync(db);
        try { conn.exec('PRAGMA busy_timeout = 5000'); conn.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`); } finally { conn.close(); }
        await fs.rename(tmp, snap);
      } catch (e) { log('data: snapshot of', path.relative(dir, db), 'failed:', e.message); await fs.rm(tmp, { force: true }).catch(() => {}); if (strict) throw e; }
    }
  }

  // Stages everything and returns the tree it makes. Mirrored folders are copied in first; one that
  // fails keeps its last copy (the error shows in status.mirrors) and the rest goes on.
  async function stage(strict = false) {
    guarded ||= await isManaged('HEAD') || await isManaged('origin/main') || await isManaged('refs/atlas/publication-main');
    for (const m of mirrorList) if (!(guarded && m.app === 'lyra')) await m.pass().catch(e => { if (strict) throw e; });
    await snapshotDbs(strict);
    const journal = ':(glob)**/inspector-exchanges.json';
    const args = [...ident, 'add', '-A','--',...(guarded ? ordinary : ['.',':(exclude)' + ownershipPath]),
      ':(glob,exclude)**/inspector-exchanges.json'];
    for (let attempt = 1; ; attempt++) {
      const a = await g(args);
      if (a.ok) break;
      const transient = /index\.lock.*File exists|No such file or directory|changed as we read it/i.test(a.err);
      if (!transient || attempt === 3) {
        checkpointError = 'git add: ' + a.err;
        status.pending = true;
        throw new Error(checkpointError);
      }
      await new Promise(resolve => setTimeout(resolve, attempt * 50));
    }
    // On Windows Git may size the old journal and then open its replacement,
    // truncating the staged blob. Read from one open file before hashing.
    const paths = await checked(['ls-files','--cached','--others','--exclude-standard','-z','--',journal,
      ...(guarded ? ordinary.slice(1) : [])]);
    for (const rel of new Set(paths.split('\0').filter(Boolean))) {
      const file = path.join(dir,rel);
      let bytes;
      try {
        if (!(await fs.lstat(file)).isFile()) throw Error('Expected regular inspector journal: ' + rel);
        bytes = await fs.readFile(file);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        await checked(['update-index','--force-remove','--',rel]);
        continue;
      }
      const blob = await checked(['hash-object','-w','--stdin'],{input:bytes});
      await checked(['update-index','--add','--cacheinfo','100644',blob,rel]);
    }
    await guardIndex();
    const t = await g(['write-tree']);
    if (!t.ok) throw new Error('git write-tree: ' + t.err.split('\n')[0]);
    checkpointError = null;
    return t.out;
  }

  // The guard (guard.mjs): files new or changed since main are checked before any commit is made. One it
  // stops leaves the index and goes on the clone's local exclude list, and shows in status.guard.
  const check = makeCheck({ allow: guardAllow });
  async function guardIndex() {
    const head = (await rev('HEAD')) ? 'HEAD' : null;
    // Inspect the exact indexed objects. A writer may have replaced or removed
    // a file since git add, and a clean filter can change its contents.
    const raw = await checked(['diff','--cached','--raw','--no-abbrev','--no-renames','--diff-filter=AMT','-z',
      ...(head ? [head] : []),'--',...(guarded ? ordinary : ['.'])], { timeout:300000 });
    const parts = raw.split('\0');
    const files = [];
    for (let i=0; i+1<parts.length; i+=2) {
      const [,mode,,oid] = parts[i].split(' ');
      if (mode === '160000') throw Error('Nested Git repository in data home: ' + parts[i+1]);
      files.push({path:parts[i+1],oid});
    }
    const input = list => list.map(f=>f.oid+'\n').join('');
    const sizes = files.length ? (await checked(['cat-file','--batch-check=%(objectsize)'],{input:input(files)})).split('\n') : [];
    const found = [];
    const inspect = (file,bytes) => {
      const reason = check(file.path,file.size,()=>bytes);
      if (reason) found.push({path:file.path,reason,at:now().toISOString()});
    };
    // Bound each batch even when many files are near the text limit.
    let batch = [], total = 0;
    async function flush() {
      if (!batch.length) return;
      const data = await checked(['cat-file','--batch'],{input:input(batch),binary:true});
      let offset = 0;
      for (const file of batch) {
        const end = data.indexOf(10,offset);
        if (end < 0 || data.toString('ascii',offset,end) !== file.oid+' blob '+file.size ||
            data[end+1+file.size] !== 10) throw Error('Cannot verify staged file: ' + file.path);
        inspect(file,data.subarray(end+1,end+1+file.size));
        offset = end+2+file.size;
      }
      batch = [];
      total = 0;
    }
    for (const [i,file] of files.entries()) {
      file.size = Number(sizes[i]);
      if (!Number.isSafeInteger(file.size)) throw Error('Cannot inspect staged file: ' + file.path);
      if (!file.size || file.size > TEXT_LIMIT || /\.snapshot$/i.test(file.path)) inspect(file,null);
      else {
        batch.push(file);
        total += file.size;
        if (total >= (8 << 20) || batch.length >= 1000) await flush();
      }
    }
    await flush();
    if (found.length) {
      for (let i = 0; i < found.length; i += 100) {
        const paths = found.slice(i,i+100).map(f=>f.path);
        // Keep the last safe version of an already tracked file.
        await checked(['--literal-pathspecs',...(head ? ['reset','-q',head] : ['rm','--cached','-q','--ignore-unmatch']), '--', ...paths]);
      }
      const ex = path.join(dir, '.git', 'info', 'exclude');
      let cur = ''; try { cur = readFileSync(ex, 'utf8'); } catch {}
      const have = new Set(cur.split(String.fromCharCode(10)));
      const lines = found.map((f) => '/' + f.path).filter((l) => !have.has(l));
      if (lines.length) { mkdirSync(path.dirname(ex), { recursive: true }); writeFileSync(ex, cur + (cur && !cur.endsWith(String.fromCharCode(10)) ? String.fromCharCode(10) : '') + lines.join(String.fromCharCode(10)) + String.fromCharCode(10)); }
      for (const f of found) log('data: guard kept ' + f.path + ' out of git: ' + f.reason);
      const known = new Set((state.blocked || []).map((b) => b.path));
      state.blocked = [...(state.blocked || []), ...found.filter((f) => !known.has(f.path))];
      saveState();
    }
    status.guard = { blocked: state.blocked || [], checkedAt: now().toISOString() };
  }

  async function changedApps(fromTree, toTree) {
    if (!fromTree) return [];
    const d = await g(['diff', '--name-only', fromTree, toTree]);
    return appsIn(d.out ? d.out.split('\n') : []);
  }

  async function commitTree(tree, parent, message, secondParent) {
    const r = await g([...ident, 'commit-tree', tree, ...(parent ? ['-p', parent] : []),
      ...(secondParent ? ['-p', secondParent] : []), '-m', message]);
    if (!r.ok) throw new Error('git commit-tree: ' + r.err.split('\n')[0]);
    return r.out;
  }

  async function push(args) {
    const [source,target] = args.at(-1).split(':');
    let r;
    try {
      const cpRef = 'refs/heads/checkpoint';
      for (let attempt=0; attempt<4; attempt++) {
        const heads = await checked(['ls-remote','--refs','origin',cpRef,'refs/heads/main']);
        const refs = new Map(heads.split('\n').filter(Boolean).map(line => line.split('\t').reverse()));
        const cp = refs.get(cpRef) || '';
        let remote = refs.get('refs/heads/main');
        if (remote) {
          await checked(['fetch','-q','--no-tags','origin','+refs/heads/main:refs/atlas/publication-main']);
          remote = await rev('refs/atlas/publication-main');
        } else if (guarded || await rev('refs/atlas/publication-main') || await rev('origin/main')) {
          throw Error('Shared main is missing');
        }
        const managed = remote && await isManaged(remote);
        let point = await rev(source);
        if (managed || guarded) {
          guarded = true;
          const base = await checked(['merge-base',point,remote]);
          if (await ordinaryChanges(base,remote))
            throw Error('Remote main has unrelated changes');
          const tree = await overlay(point,remote);
          const containsRemote = (await g(['merge-base','--is-ancestor',remote,point])).ok;
          if (target === 'refs/heads/main') {
            if (!containsRemote) point = await commitTree(tree,point,'Reconcile Atlas data with Lyra publication',remote);
            else if (tree !== await treeOf(point)) point = await commitTree(tree,point,'Preserve published Lyra data');
          } else if (tree !== await treeOf(point) || !containsRemote) {
            point = await commitTree(tree,remote,'Atlas data checkpoint');
          }
        } else if (target === cpRef && remote && !(await g(['merge-base','--is-ancestor',remote,'HEAD'])).ok) {
          // A checkpoint lease alone cannot detect an unrelated change on main.
          throw Error('Remote main has unrelated changes');
        }
        // Every checkpoint update leases the previous checkpoint head. A
        // migrated publisher advances both refs atomically, fencing old views.
        const lease = '--force-with-lease='+target+':'+(target === cpRef ? cp : remote || '');
        if (target !== cpRef && remote && !(await g(['merge-base','--is-ancestor',remote,point])).ok)
          throw Error('Remote main diverged');
        r = await g(['push','-q',lease,'origin',point+':'+target],{timeout:300000});
        if (r.ok) {
          if (guarded && target !== cpRef && point !== await rev('HEAD')) {
            await checked(['update-ref','HEAD',point]);
            await checked(['reset','-q',point,'--',...protectedPaths]);
          }
          break;
        }
      }
    } catch (e) { r = {ok:false,err:e.message}; }
    state.failedPushes ||= {};
    if (r.ok) {
      syncError = null;
      status.lastPush = state.lastPush = now().toISOString();
      delete state.failedPushes[target];
    } else {
      const error = 'push refused: ' + target + ': ' + r.err;
      state.failedPushes[target] = {source,error};
      log('data:', error);
    }
    saveState();
    return r.ok;
  }

  // Main moves to `tree` as one commit; the checkpoint branch follows it.
  async function commitMain(tree, message) {
    const main = await rev('HEAD');
    if (main && (await treeOf('HEAD')) === tree) return null;
    const sha = await commitTree(tree, main, message);
    const u = await g(['update-ref', 'HEAD', sha]);
    if (!u.ok) throw new Error('git update-ref: ' + u.err);
    log('data: commit', sha.slice(0, 7), message);
    if (await push(['HEAD:refs/heads/main'])) await push(['--force', 'HEAD:refs/heads/checkpoint']);
    return await rev('HEAD');
  }

  // The day commit, named after the day the data is from, listing the apps that changed.
  async function dayCommit(tree, reason) {
    const main = await treeOf('HEAD');
    const apps = await changedApps(main, tree);
    const from = state.lastCheckpoint ? new Date(state.lastCheckpoint) : now();
    const sha = await commitMain(tree, `${dayName(from)}: ${apps.join(', ') || 'data'}${reason ? ` (${reason})` : ''}`);
    if (sha) {
      status.lastDayCommit = state.lastDayCommit = now().toISOString();
      // The quarter hours of the day just committed become "yesterday".
      const today = await rev('refs/atlas/today');
      if (today) { await g(['update-ref', 'refs/atlas/yesterday', today]); await g(['update-ref', '-d', 'refs/atlas/today']); }
    }
    return sha;
  }

  // Only the active director creates the readable tree. A refused backup
  // never authorizes migration. Normal checkpoints still run on failure.
  async function organized(tree) {
    if (!layout) return tree;
    const running=state.layoutPending;
    try {
      const {layoutPlan,applyLayout}=await import('./layout-migration.mjs');
      const plan=await layoutPlan(dir,tree,checked);
      if (!plan.count && plan.initial) return tree;
      if (plan.initial && status.guard.blocked.length)
        log('data layout: only records present in the guarded snapshot will migrate');
      status.layout={count:plan.count};
      if ((plan.initial || plan.guideMoves) && !running) {
        if (syncError || Object.keys(state.failedPushes || {}).length) throw Error('Waiting for data backup to recover');
        await commitMain(tree,'Before workspace layout migration');
        const before=await rev('HEAD');
        const remote=await checked(['ls-remote','--refs','origin','refs/heads/main']);
        if (!before || remote.split(/\s/)[0]!==before || state.failedPushes?.['refs/heads/main'])
          throw Error('Could not verify the pre-migration backup');
        state.layoutPending=before;
        saveState();
      }
      if (plan.changes.length) {
        await applyLayout(dir,plan,checked,check);
        tree=await checked(['write-tree']);
      }
      if (state.layoutPending) {
        await commitMain(tree,'After workspace layout migration');
        if (state.failedPushes?.['refs/heads/main']) throw Error('Waiting to publish the migrated layout');
        state.layoutBefore=state.layoutPending;
        state.layoutAfter=await rev('HEAD');
        delete state.layoutPending;
        state.lastTree=tree;
        saveState();
      }
      status.layout.before=state.layoutBefore;
      status.layout.after=state.layoutAfter;
    } catch (error) {
      status.layout={error:error.message};
      log('data layout:',error.message);
    }
    return tree;
  }

  // Every 15 minutes. Returns what it did: 'off' | 'same' | 'checkpoint' | 'day'.
  function tick({ reason = '' } = {}) {
    return serial(async () => {
      if (!status.ready) return 'off';
      try {
        await reconcileMain();
        const tree = await organized(await stage());
        const today = dayKey(now());
        let did = 'same';
        const mainRetry = state.failedPushes?.['refs/heads/main'];
        if (mainRetry) await push(['HEAD:refs/heads/main']);
        if (tree !== state.lastTree) {
          const parent = (await rev('refs/atlas/today')) || (await rev('HEAD'));
          const local = await commitTree(tree, parent, `checkpoint ${now().toISOString()}`);
          await g(['update-ref', 'refs/atlas/today', local]);
          const main = await rev('HEAD');
          const cp = await commitTree(tree, main, `checkpoint: ${(await changedApps(await treeOf('HEAD'), tree)).join(', ') || 'data'}`);
          state.lastTree = tree;
          status.lastCheckpoint = state.lastCheckpoint = now().toISOString();
          did = 'checkpoint';
          await push(['--force', `${cp}:refs/heads/checkpoint`]);
        } else if (state.failedPushes?.['refs/heads/checkpoint'] || mainRetry && !state.failedPushes?.['refs/heads/main']) {
          const main = await rev('HEAD');
          const source = tree === await treeOf(main) ? main : await commitTree(tree,main,'Atlas data checkpoint');
          await push([source + ':refs/heads/checkpoint']);
        }
        if (state.day && state.day !== today) { if (await dayCommit(tree, reason)) did = 'day'; }
        state.day = today;
        saveState();
        status.pending = (await treeOf('HEAD')) !== tree || Object.keys(state.failedPushes || {}).length > 0;
        status.apps = await listApps();
        return did;
      } catch (e) {
        checkpointError = String(e.message || e);
        status.pending = true;
        log('data:', status.error);
        return 'error';
      }
    });
  }

  // Main takes what is there now, under a name: "Save now", before and after a restore, at shutdown.
  function save(message) {
    return serial(async () => {
      if (!status.ready) throw new Error('the data home is not ready');
      await reconcileMain();
      const tree = await organized(await stage());
      const sha = message === 'shutdown' ? await dayCommit(tree, 'shutdown') : await commitMain(tree, clean(message) || `${dayName(now())}: saved by hand`);
      if (!sha && state.failedPushes?.['refs/heads/main'] && await push(['HEAD:refs/heads/main']))
        await push(['HEAD:refs/heads/checkpoint']);
      state.lastTree = tree; state.day = dayKey(now()); saveState();
      status.pending = Object.keys(state.failedPushes || {}).length > 0;
      return sha;
    });
  }

  // Takes one app's folder back to a commit (main's history, or a local quarter hour). The caller
  // stops the app first and starts it again after.
  function restore(app, commit) {
    if (!APP_NAME.test(app)) return Promise.reject(new Error('bad app name'));
    const m = mirrorList.find((x) => x.app === app);
    if (m) return Promise.reject(new Error(mirrorRestoreRefusal(app, m.from)));
    if (!SHA.test(String(commit))) return Promise.reject(new Error('bad commit'));
    return serial(async () => {
      if (app === 'lyra' && (guarded || (await publication.read(app)))) throw Error('Use the exact Lyra handover revision to restore');
      const at = await rev(commit);
      if (!at) throw new Error('no such commit here');
      const tree = await stage();
      await commitMain(tree, `${dayName(now())}: before restoring ${app}`);
      const rel = `apps/${app}`;
      await g(['rm', '-r', '-q', '--ignore-unmatch', '--', rel]);
      const had = (await g(['cat-file', '-e', `${at}:${rel}`])).ok;
      if (had) { const c = await g(['checkout', at, '--', rel]); if (!c.ok) throw new Error('git checkout: ' + c.err); }
      await fs.mkdir(path.join(dir, rel), { recursive: true });
      // SQLite: the snapshot becomes the live file again.
      const walk = async (d) => {
        for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) await walk(p);
          else if (e.name.endsWith('.snapshot')) {
            const live = p.slice(0, -'.snapshot'.length);
            await fs.rm(live + '-wal', { force: true }); await fs.rm(live + '-shm', { force: true });
            await fs.copyFile(p, live);
          }
        }
      };
      await walk(path.join(dir, rel));
      const after = await stage();
      const sha = await commitMain(after, `${dayName(now())}: ${app} restored to ${at.slice(0, 7)}`);
      state.lastTree = after; saveState();
      return sha || at;
    });
  }

  // What can be restored: main's commits, and the local quarter hours of today and yesterday.
  async function history(app, limit = 80) {
    const fmt = ['--format=%H%x09%cI%x09%s'];
    const rows = [];
    const read = async (args, kind) => {
      const r = await g(['log', ...fmt, ...args]);
      for (const line of r.ok && r.out ? r.out.split('\n') : []) {
        const [sha, date, subject] = line.split('\t');
        rows.push({ sha, date, subject, kind: kind === 'main' ? (/checkpoint/.test(subject) ? 'checkpoint' : 'commit') : 'quarter' });
      }
    };
    const scope = app && APP_NAME.test(app) ? ['--', `apps/${app}`] : [];
    await read(['-n', String(limit), 'HEAD', ...scope], 'main');
    for (const ref of ['refs/atlas/today', 'refs/atlas/yesterday']) {
      if (await rev(ref)) await read(['-n', '200', ref, '--not', 'HEAD', ...scope], 'local');
    }
    const seen = new Set();
    return rows.filter((r) => !seen.has(r.sha) && seen.add(r.sha)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit + 200);
  }

  function directorCheckpoint() {
    return serial(async () => {
      if (!status.ready) throw new Error('Data home unavailable');
      await commitMain(await stage(true), 'Atlas director handover');
      const sha = await rev('HEAD');
      if (!sha || !(await push(['HEAD:refs/heads/main']))) throw new Error('Director checkpoint was not published');
      return {repo, sha:await rev('HEAD')};
    });
  }
  async function targetReady() {
    guarded ||= await isManaged('HEAD') || await isManaged('origin/main') || !!await publication.read('lyra');
    const clean = await g(['status','--porcelain','--',...(guarded ? ordinary : ['.'])]);
    if (!clean.ok || clean.out) throw new Error('Target data home has local changes');
    const options = {env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'Never'}};
    if (!(await g(['-c','credential.interactive=false','fetch','-q','origin','main'],options)).ok || !(await g(['merge-base','--is-ancestor','HEAD','FETCH_HEAD'])).ok)
      throw new Error('Target data home cannot fast-forward to shared main');
    const writable = await g(['-c','credential.interactive=false','push','--dry-run','--no-verify','origin','FETCH_HEAD:refs/heads/main'],options);
    if (!writable.ok) throw new Error('Target data home requires working repository write credentials');
  }
  function acceptCheckpoint(point) {
    return serial(async () => {
      if (!status.ready || point?.repo !== repo || !/^[a-f0-9]{40}$/.test(point.sha)) throw new Error('Incompatible director checkpoint');
      guarded ||= await isManaged('HEAD') || await isManaged('origin/main') || !!await publication.read('lyra');
      const dirty = await g(['status','--porcelain','--',...(guarded ? ordinary : ['.'])]);
      if (!dirty.ok || dirty.out) throw new Error('Target data home has local changes');
      await checked(['fetch','-q','origin','main']);
      const remote = await rev('FETCH_HEAD');
      if (remote !== point.sha && (!guarded || !(await g(['merge-base','--is-ancestor',point.sha,remote])).ok ||
          await checked(['diff','--name-only',point.sha,remote,'--',...ordinary])))
        throw new Error('Director checkpoint does not match remote main');
      if (!(await g(['merge-base','--is-ancestor','HEAD',remote])).ok) throw Error('Cannot fast-forward director checkpoint');
      await advance(remote);
      if (await rev('HEAD') !== remote) throw Error('Cannot apply exact director checkpoint');
    });
  }
  return { status, dir, init, folderFor, tick, save, restore, history, mergeFrom,
    syncMain: () => serial(() => reconcileMain({ required:true })),
    directorCheckpoint, targetReady, acceptCheckpoint, publication, withExclusive: serial };
}

export function mirrorRestoreRefusal(app, from) {
  return `${app} is not restored by Atlas: its folder is a copy of ${from}, taken before every checkpoint, and Atlas does not run ${app}, so it cannot stop it. Restore it by hand (Atlas → Data shows how); its history stays here.`;
}

function clean(message) { return String(message || '').replace(/[\r\n]+/g, ' ').replace(/[^\p{L}\p{N} .,:;'()@/+-]/gu, '').trim().slice(0, 120); }
