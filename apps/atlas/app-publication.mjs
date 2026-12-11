import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { MAX_BYTES } from './guard.mjs';

const exec = promisify(execFile);
export const ownershipPath = 'atlas/ownership/lyra.json';
export const protectedPaths = ['apps/lyra', ownershipPath];
const database = 'apps/lyra/music.db';
const sha = /^[a-f0-9]{40}$/;
const device = /^[a-z0-9][a-z0-9-]{0,80}$/;
const validDevice = value => typeof value === 'string' && device.test(value);
const version = 1;

export function createAppPublication({ dir, device: localDevice }) {
  // A fresh private index and work tree for every operation. A capture has
  // already closed SQLite before Git starts and is immutable until we return.
  async function run(app, action) {
    if (app !== 'lyra') throw Error('Unsupported app publication');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-publication-'));
    const env = {...process.env, GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'Never'};
    for (const key of Object.keys(env)) if (/^GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|SHALLOW_FILE)$/i.test(key)) delete env[key];
    async function git(cwd, args, binary = false) {
      const result = await exec('git', ['-c','user.name=Atlas','-c','user.email=atlas@localhost','-c','credential.interactive=false', ...args],
        { cwd, env, windowsHide:true, timeout:120000, maxBuffer:MAX_BYTES + 1024, encoding:binary ? 'buffer' : 'utf8' });
      return binary ? result.stdout : result.stdout.trim();
    }
    const g = (...args) => git(tmp, args);
    const fetched = 'refs/atlas/publication/' + randomUUID();
    try {
      // Share the clone's object cache so each poll only transfers missing
      // objects. Git operates on a private work tree, index and fetched ref.
      env.GIT_DIR = await git(dir,['rev-parse','--absolute-git-dir']);
      env.GIT_WORK_TREE = tmp;
      env.GIT_INDEX_FILE = path.join(tmp,'index');
      async function load() {
        await g('fetch','-q','--no-tags','--no-write-fetch-head','origin','+refs/heads/main:'+fetched);
        const head = await g('rev-parse',fetched);
        if (!await g('ls-tree',head,'--',ownershipPath)) return {head, record:null};
        const record = JSON.parse(await g('show',head + ':' + ownershipPath));
        if (record.app !== app || record.version !== version || !validDevice(record.owner) ||
            !Number.isSafeInteger(record.revision) || record.revision < 1 ||
            !Number.isSafeInteger(record.epoch) || record.epoch < 1 ||
            !(record.snapshot === null || sha.test(record.snapshot))) throw Error('Incompatible app ownership record');
        if (record.snapshot && await g('rev-parse',head + ':' + database) !== record.snapshot) throw Error('Shared app snapshot disagrees with ownership');
        return {head, record};
      }
      return await action({tmp, g, git, load, fetched});
    } finally {
      if (env.GIT_DIR) await g('update-ref','-d',fetched).catch(() => {});
      await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});
    }
  }
  async function mutate(kind, input) {
    const {app, owner, to, transferId, file} = input;
    if (localDevice && owner !== localDevice) throw Error('This device cannot publish for another app owner');
    if (!validDevice(owner) || (kind === 'release' && (!validDevice(to) || to === owner ||
        typeof transferId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(transferId)))) throw Error('Invalid owner transition');
    if ((input.version ?? version) !== version) throw Error('Incompatible queued app publication');
    if (kind !== 'bootstrap' && !file) throw Error('A consistent app capture is required');
    return run(app, async ({tmp, g, load, fetched}) => {
      let blob = null;
      if (file) {
        const capture = path.join(tmp,'capture.db');
        if (!(await fs.lstat(file)).isFile()) throw Error('Invalid snapshot file');
        await fs.copyFile(file,capture);
        if ((await fs.stat(capture)).size > MAX_BYTES) throw Error('App snapshot exceeds size limit');
        const {DatabaseSync} = await import('node:sqlite');
        const db = new DatabaseSync(capture,{readOnly:true});
        let clean;
        try {
          clean = db.prepare('PRAGMA quick_check').get().quick_check === 'ok' &&
            !db.prepare("SELECT 1 FROM kv WHERE key IN ('spotify_tokens','spotify_pkce') LIMIT 1").get();
        } catch { clean = false; }
        finally { db.close(); }
        if (!clean) throw Error('Invalid or credential-bearing Lyra capture');
        blob = await g('hash-object','-w','--no-filters',capture);
      }
      for (let attempt=0; attempt<5; attempt++) {
        const {head,record} = await load();
        if (kind === 'bootstrap') {
          if (record && record.owner === owner && record.epoch === 1 && (!blob || record.snapshot === blob)) return record;
          if (record) throw Error('App ownership already initialized');
        } else {
          if (kind === 'release' && record?.owner === to && record.epoch === input.epoch + 1 &&
              record.transferId === transferId && record.receipt?.from === owner &&
              record.receipt.revision === input.revision && record.receipt.snapshot === blob) return record;
          if (kind === 'publish' && record?.owner === owner && record.epoch === input.epoch &&
              record.revision === input.revision + 1 && record.snapshot === blob) return record;
          if (!record || record.owner !== owner || record.epoch !== input.epoch || record.revision !== input.revision)
            throw Error('Stale app ownership or publication revision');
          if (kind === 'publish' && record.snapshot === blob) return record;
        }
        const next = {version, app, owner:kind === 'release' ? to : owner, epoch:(record?.epoch ?? 1) + (kind === 'release' ? 1 : 0),
          revision:(record?.revision ?? 0) + 1, snapshot:blob, transferId:kind === 'release' ? transferId : record?.transferId ?? null,
          receipt:kind === 'release' ? {from:owner,revision:input.revision,snapshot:blob} : record?.receipt ?? null};
        await g('read-tree',head);
        if (blob) {
          await g('rm','-qrf','--cached','--ignore-unmatch','--','apps/lyra');
          await g('update-index','--add','--cacheinfo','100644',blob,database);
        }
        const meta = path.join(tmp,'record.json');
        await fs.writeFile(meta,JSON.stringify(next)+'\n');
        await g('update-index','--add','--cacheinfo','100644',await g('hash-object','-w',meta),ownershipPath);
        const commit = await g('commit-tree',await g('write-tree'),'-p',head,'-m','Lyra '+kind);
        try {
          const cpRef = 'refs/heads/checkpoint';
          const cp = (await g('ls-remote','--refs','origin',cpRef)).split('\t')[0];
          let cpCommit = commit;
          if (cp) {
            await g('fetch','-q','--no-tags','--no-write-fetch-head','origin','+'+cpRef+':'+fetched);
            if (await g('rev-parse',fetched) !== cp) continue;
            await g('read-tree',cp);
            await g('rm','-qrf','--cached','--ignore-unmatch','--',...protectedPaths);
            if (await g('ls-tree',commit,'--','apps/lyra'))
              await g('read-tree','--prefix=apps/lyra/',commit+':apps/lyra');
            await g('update-index','--add','--cacheinfo','100644',await g('rev-parse',commit+':'+ownershipPath),ownershipPath);
            cpCommit = await g('commit-tree',await g('write-tree'),'-p',commit,'-m','checkpoint: Lyra '+kind);
          }
          await g('push','-q','--atomic','--force-with-lease=refs/heads/main:'+head,
            '--force-with-lease='+cpRef+':'+cp,'origin',commit+':refs/heads/main',cpCommit+':'+cpRef);
          return next;
        } catch (error) {
          const seen = await load();
          if (seen.head === head && attempt === 4) throw error;
          if (JSON.stringify(seen.record) === JSON.stringify(next)) return next;
        }
      }
      throw Error('Shared main changed repeatedly during publication');
    });
  }
  return {
    read:app => run(app,async ({load}) => (await load()).record),
    bootstrap:input => mutate('bootstrap',input),
    publish:input => mutate('publish',input),
    release:input => mutate('release',input),
    restore:({app,revision,file}) => run(app,async ({tmp,git,load}) => {
      const {record} = await load();
      if (!record?.snapshot || record.revision !== revision) throw Error('Exact app revision is unavailable');
      const bytes = await git(tmp,['cat-file','blob',record.snapshot],true);
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(temp,bytes,{flag:'wx',mode:0o600,flush:true});
        await fs.link(temp,file);
      } finally { await fs.rm(temp,{force:true}); }
      return record;
    }),
  };
}
