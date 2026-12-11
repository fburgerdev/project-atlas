import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { echoRevision } from './echo-publish.mjs';

const exec = promisify(execFile);
const records = 'Echo/records/';
const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

// Called after the private-client and director checks in the Atlas router.
export function readEchoChanges(cacheDir, url) {
  if (url.pathname === '/api/echo/revision') return echoRevision(cacheDir).then(revision => ({ revision }));
  if (url.pathname === '/api/echo/diff') return echoDiff(cacheDir, Object.fromEntries(url.searchParams));
  throw bad('Unknown Echo changes endpoint', 404);
}

// Resolve both ends against the published branch. A retry or later page can pin
// its target even if a newer publication landed in the meantime.
export async function echoDiff(cacheDir, { from, to, cursor = 0, limit = 50 } = {}) {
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
  const base = from || '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  const lines = (await git('diff', '--name-status', '--no-renames', '-z', base, to)).split('\0');
  const changes = [];
  let i = cursor, bytes = 0;
  for (; 2 * i + 1 < lines.length && changes.length < limit; i++) {
    const [status, path] = lines.slice(i * 2, i * 2 + 2);
    const change = { op: { A: 'add', D: 'delete', M: 'edit' }[status] || 'edit' };
    if (path.startsWith(records)) {
      const raw = await git('cat-file', 'blob', (status === 'D' ? from : to) + ':' + path);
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
