import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { echoRevision } from './echo-publish.mjs';

const exec = promisify(execFile);
const records = 'System/Records/';
const legacy = 'Echo/records/';
// A directory move is not a deletion followed by a new instruction.
function alignRecords(raw) {
  const rows = new Map();
  for (let i=0;i+1<raw.length;i+=2) {
    const name=raw[i+1].replace(/^Echo\/records\//,records);
    if (!name.startsWith(records) || !rows.has(name)) {
      rows.set(name,raw[i]);
      continue;
    }
    const a=rows.get(name).split(' '), b=raw[i].split(' ');
    const old=a[4]==='D'?a:b, added=a[4]==='A'?a:b;
    if (old[4]!=='D' || added[4]!=='A') throw bad('Duplicate record in Echo');
    if (old[2]===added[3]) rows.delete(name);
    else rows.set(name,[old[0],added[1],old[2],added[3],'M'].join(' '));
  }
  return [...rows].flatMap(([name,info])=>[info,name]);
}
const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

// Keep one cat-file process per page. Request one blob at a time to
// stop at the byte boundary without buffering up to 100 large records.
// Only Git object IDs and fixed or validated index paths enter stdin.
// Read each header, declared body length in bytes and trailing newline
// separately. JSON can contain multiple lines and multibyte characters.
export function batchBlobs(cacheDir) {
  let child, closed, chunks, failure;
  let pending = Buffer.alloc(0);
  function open() {
    child = spawn('git', ['--git-dir=' + cacheDir, 'cat-file', '--batch'],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child.on('error', err => { failure = err; });
    child.stdin.on('error', err => { failure ||= err; child.kill(); });
    closed = new Promise(resolve => child.once('close', resolve));
    chunks = child.stdout[Symbol.asyncIterator]();
  }
  async function next() {
    const { value, done } = await chunks.next();
    if (done) throw failure || Error('Incomplete Echo blob response');
    return value;
  }
  return {
    async read(spec) {
      if (!child) open();
      child.stdin.write(spec + '\n');
      let end;
      while ((end = pending.indexOf(10)) === -1) {
        if (pending.length > 100) throw Error('Invalid Echo blob header');
        pending = Buffer.concat([pending, await next()]);
      }
      const header = /^([a-f0-9]{40}) blob (\d+)$/.exec(pending.toString('ascii', 0, end));
      if (!header) throw Error('Missing or invalid Echo blob');
      const size = Number(header[2]);
      if (size > (32 << 20)) {
        // Do not drain an arbitrarily large object after refusing its header.
        failure = Object.assign(Error('Echo blob exceeds the Git read limit'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
        child.kill();
        throw failure;
      }
      pending = pending.subarray(end + 1);
      const data = Buffer.allocUnsafe(size);
      let offset = 0;
      while (offset < size) {
        if (!pending.length) pending = await next();
        const taken = pending.copy(data, offset);
        offset += taken;
        pending = pending.subarray(taken);
      }
      if (!pending.length) pending = await next();
      if (pending[0] !== 10) throw Error('Invalid Echo blob terminator');
      pending = pending.subarray(1);
      return data.toString('utf8');
    },
    async close() {
      if (!child) return;
      child.stdin.end();
      child.stdout.destroy();
      const code = await closed;
      if (failure || code !== 0) throw failure || Error('Echo blob reader failed');
    },
  };
}

// Called after the private-client and director checks in the Atlas router.
export function readEchoChanges(cacheDir, url) {
  if (url.pathname === '/api/echo/revision') return echoRevision(cacheDir).then(revision => ({ revision }));
  if (url.pathname === '/api/echo/diff') return echoDiff(cacheDir, Object.fromEntries(url.searchParams));
  throw bad('Unknown Echo changes endpoint', 404);
}

// Resolve both ends against the published branch. A retry or later page can pin
// its target even if a newer publication landed in the meantime.
export async function echoDiff(cacheDir, { from, to, cursor = 0, limit = 50, audience } = {}) {
  const git = async (...args) => (await exec('git', ['--git-dir=' + cacheDir, ...args],
    { maxBuffer: 32 << 20, windowsHide: true })).stdout;
  cursor = Number(cursor);
  limit = Number(limit);
  if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100)
    throw bad('invalid Echo page');
  for (const rev of [from, to]) if (rev && !/^[0-9a-f]{40}$/.test(rev)) throw bad('invalid Echo revision');
  let head;
  try { head = (await git('rev-parse', '--verify', 'refs/echo/published')).trim(); }
  catch { throw bad('no published Echo revision', 503); }
  to ||= head;
  try {
    await git('merge-base', '--is-ancestor', to, head);
    if (from) await git('merge-base', '--is-ancestor', from, to);
  } catch { throw bad('Echo revision outside published history', 409); }
  const blobs = batchBlobs(cacheDir);
  try {
    return await readPage(git, blobs, { from, to, cursor, limit, audience });
  } finally {
    await blobs.close();
  }
}

async function readPage(git, blobs, { from, to, cursor, limit, audience }) {
  async function locate(rev) {
    if (!rev || !['athena','mnemo'].includes(audience)) return;
    for (const root of ['System/','Echo/']) {
      const file=root+audience+'.json';
      if (await git('ls-tree',rev,'--',file)) return file;
    }
  }
  const indexed=await locate(to);
  if (audience === 'mnemo' && !indexed) return {from:from || null,to,changes:[],nextCursor:null};
  if (indexed) {
    const index = async (rev,file=indexed) => JSON.parse(await blobs.read(rev + ':' + file));
    const previous = await locate(from);
    const before = new Map(previous ? (await index(from,previous)).map(row => [row.id,row.hash]) : []);
    // The first attributed export includes the entire retained history.
    // Preserve the existing import boundary instead of actioning old chats.
    const cutoff = from && !previous ? Number(await git('show','-s','--format=%ct',from)) * 1000 : null;
    const rows = (await index(to)).filter(row => before.get(row.id) !== row.hash &&
      (cutoff == null || row.ts > cutoff));
    const changes = [];
    let i = cursor, bytes = 0;
    for (; i < rows.length && changes.length < limit; i++) {
      const {id} = rows[i];
      if (!/^[a-f0-9]{64}$/.test(id)) throw bad('Invalid Echo record');
      const raw = await blobs.read(to + ':' + (indexed.startsWith('System/') ? records : legacy) + id + '.json');
      bytes += Buffer.byteLength(raw);
      if (changes.length && bytes > (2 << 20)) break;
      changes.push({op:before.has(id) ? 'edit' : 'add',record:JSON.parse(raw)});
    }
    return {from:from || null,to,changes,nextCursor:i < rows.length ? i : null};
  }
  const base = from || '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  // Use Git's object IDs directly. Resolving thousands of rev:path names
  // repeatedly scans the same large records directory. The old ID is the
  // only source of a deleted record, even on a later pinned page.
  const lines = alignRecords((await git('diff', '--raw', '--no-abbrev', '--no-renames', '-z', base, to)).split('\0'));
  const changes = [];
  let i = cursor, bytes = 0;
  for (; 2 * i + 1 < lines.length && changes.length < limit; i++) {
    const [info, path] = lines.slice(i * 2, i * 2 + 2);
    const [, , before, after, status] = info.split(' ');
    if (/^(?:Echo|System)\/(?:athena|mnemo|Manifest)\.json$/.test(path)) continue;
    const change = { op: { A: 'add', D: 'delete', M: 'edit' }[status] || 'edit' };
    if (path.startsWith(records)) {
      const raw = await blobs.read(status === 'D' ? before : after);
      if (changes.length && bytes + Buffer.byteLength(raw) > (2 << 20)) break;
      bytes += Buffer.byteLength(raw);
      change.record = JSON.parse(raw);
    } else {
      change.record = { source: 'mnemo', kind: 'projection', author: 'system', id: path, path };
    }
    changes.push(change);
  }
  return { from: from || null, to, changes, nextCursor: 2 * i + 1 < lines.length ? i : null };
}
