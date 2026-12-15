import {checkpointFolder} from './transfer-contracts.mjs';
import {guideEntry} from '../agent-guide.mjs';
import {safeFile} from '../record-files.mjs';
// A mirror: an app that keeps its data in a folder of its own (Hestia in %LOCALAPPDATA%\app-ai,
// which also holds machine-local clones, worktrees and secrets) has that folder copied into
// apps/<app>/ of the data home before each stage. Atlas then commits it like any other app's folder.
//
// What is copied is exactly what the source's own rules let through: in a git repo,
// `git ls-files -co --exclude-standard` (its .gitignore files decide), elsewhere every file. Then the
// mirror's excludes take out what can be rebuilt or is a cache (DEFAULT_EXCLUDES, or config
// `mirrorExclude`), and a file larger than GitHub takes (100 MB) is skipped and named in the status.
//
// Only changed files are copied (size and modification time; the copy gets the source's time), each
// through a temp file and a rename, so git never sees half a file. Files that left the source, or are
// excluded now, leave the copy, and with it the tracked set at the next `git add -A`.
//
// The source is only ever read: no write, no git command that takes a lock (--no-optional-locks).
// If the source cannot be listed or lists nothing, nothing is deleted from the copy.

import { execFile } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';

// Measured on 07-12-2026 in Florian's %LOCALAPPDATA%\app-ai (tracked set: 6,193 files, 864 MB; see
// docs/data.md): what follows is rebuilt by the app or is a log.
export const DEFAULT_EXCLUDES = {
  hestia: [
    'config.json', 'google-token.json', '*.agekey', 'mnemo/', 'brain/', 'repos/', 'worktrees/',
    'talos-snapshots/', 'talos-device.json', 'talos-paused',
    'codekit-data/mirrors/', // bare git mirrors of the game repos (4.8 MB); Code Kit clones them again
    'codekit-data/runs/', // Code Kit's checked-out builds of a repo (5.8 MB); made again from the repo
    'codekit-data/logs/', // Code Kit's run logs
    'startup.txt', // the start log run.cmd writes
    '*.log',
    // Personal documents: what was uploaded into a thread, and documents and images anywhere
    // (signed forms, certificates, ID scans, password exports). They were left out of the data repo
    // on purpose at its merge (07-12-2026) and belong only encrypted in the vault's Files/. The
    // conversations and Markdown artifacts stay.
    'threads/*/uploads/',
    '*.pdf', '*.png', '*.jpg', '*.jpeg', '*.heic', '*.webp', '*.gif',
    '*.csv', '*.xls', '*.xlsx', '*.doc', '*.docx', '*.pfx', '*.p12', '*.zip',
  ],
};

// GitHub refuses a file over 100 MB, and one such file would stop every push.
export const MAX_BYTES = 95 * 1000 * 1000;

const TMP = '.atlas-mirror.tmp'; // ends in .tmp: the data home's .gitignore leaves it out

function run(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['--no-optional-locks', '-C', cwd, ...args], { windowsHide: true, maxBuffer: 256 << 20, timeout: 120000 },
      (err, stdout, stderr) => (err ? reject(new Error(`git ${args[0]}: ${(stderr || err.message).trim().split('\n')[0]}`)) : resolve(stdout)));
  });
}

// gitignore-like patterns, simplified: "a/b/" a folder (and all below it), "a/*/c" a path, a pattern
// without a slash ("*.log", "startup.txt") a file name anywhere. "*" stays within one folder, "**" not.
export function excludeMatcher(patterns = []) {
  const res = [];
  for (const raw of patterns) {
    let p = String(raw || '').trim().replace(/\\/g, '/');
    if (!p || p.startsWith('#')) continue;
    const dir = p.endsWith('/');
    p = p.replace(/^\/+|\/+$/g, '');
    const anywhere = !p.includes('/');
    const body = p.split(/(\*\*|\*|\?)/).map((t) => (t === '**' ? '.*' : t === '*' ? '[^/]*' : t === '?' ? '[^/]' : t.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('');
    res.push(new RegExp(`${anywhere ? '(^|/)' : '^'}${body}${dir ? '/' : '(/|$)'}`));
  }
  return (rel) => res.some((r) => r.test(rel));
}

// The files the source's own rules let through, as '/'-separated relative paths.
export async function listSource(from, portable) {
  if (!portable && existsSync(path.join(from, '.git'))) {
    const all = (await run(from, ['ls-files', '-co', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
    // Tracked once but ignored now (committed before the rule existed): the rules win.
    const ignored = new Set((await run(from, ['ls-files', '-ci', '--exclude-standard', '-z'])).split('\0').filter(Boolean));
    // A nested repo shows as "dir/": not a file of this one.
    return [...new Set(all)].filter((f) => !ignored.has(f) && !f.endsWith('/'));
  }
  const out = [];
  const walk = async (d, rel) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!portable || portable.directories?.test(r)) await walk(path.join(d, e.name), r);
      } else if (e.isFile() && (!portable || portable.files.test(r))) out.push(r);
    }
  };
  await walk(from, '');
  return out;
}

const inside = (a, b) => { const r = path.relative(path.resolve(b), path.resolve(a)); return !r || (!r.startsWith('..') && !path.isAbsolute(r)); };

// Runs `fn` over `items`, `n` at a time.
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

export function createMirror({ app, from, to, exclude, portable, enabled, maxBytes = MAX_BYTES, log = () => {} }) {
  from = path.resolve(String(from || ''));
  const legacyGuide=rel=>/^AGENT\.md$/i.test(rel);
  const guide=rel=>legacyGuide(rel) || /^Agent\//i.test(rel) || (app==='athena' && /^trees\/[^/]+\/AGENT\.md$/i.test(rel));
  const excluded = excludeMatcher(exclude ?? DEFAULT_EXCLUDES[app] ?? []);
  const status = { app, from, lastPass: null, files: 0, bytes: 0, copied: 0, deleted: 0, skipped: [], error: null };

  async function pass() {
    try {
      if (enabled && !enabled()) return {paused:true};
      if (!path.isAbsolute(String(from)) || !existsSync(from)) throw new Error(`the folder to copy, ${from}, is not there`);
      if (inside(to, from) || inside(from, to)) throw new Error('the copy and its source overlap');
      if (portable && (!(await fs.lstat(from)).isDirectory() || path.resolve(await fs.realpath(from)) !== from))
        throw new Error('Linked runtime directory');
      // Only regular files in the contract are candidates. Keep device-local
      // exclusions even if a custom profile also supplies its own ignores.
      const blocked = portable ? excludeMatcher(DEFAULT_EXCLUDES[app] || []) : () => false;
      const listed = await listSource(from,portable);
      if (!listed.length) throw new Error(`${from} lists no files; nothing copied or deleted`);
      const candidates=listed.filter(rel=>!excluded(rel) && !blocked(rel));
      const hasGuideEntry=candidates.includes(guideEntry);

      const want = new Set();
      const skipped = [];
      let copied = 0, bytes = 0;
      // The data checkout owns the workspace guide. A stale local profile
      // must never replace it during a mirror pass.
      await pool(candidates, 16, async (rel) => {
        const src = path.join(from, ...rel.split('/'));
        let s;
        try { s = await fs.stat(src); } catch { return; } // gone since the listing (or a deleted tracked file)
        if (!s.isFile()) return;
        if (s.size > maxBytes) { skipped.push(rel); return; }
        want.add(rel);
        bytes += s.size;
        const dst = path.join(to, ...rel.split('/'));
        if (portable) {
          const parent = path.dirname(dst);
          await fs.mkdir(parent, { recursive:true });
          if (path.relative(await fs.realpath(parent),parent)) throw new Error('Linked checkpoint directory');
        }
        if (guide(rel)) {
          if (legacyGuide(rel) && (hasGuideEntry || existsSync(path.join(to,guideEntry)))) return;
          // Seed missing guides only. A concurrent edit must win even if it
          // appeared after listing this profile.
          await fs.mkdir(to,{recursive:true});
          const target=await safeFile(to,rel,true);
          try { await fs.copyFile(src,target,fs.constants.COPYFILE_EXCL); copied++; }
          catch (err) { if (err.code!=='EEXIST') throw err; }
          return;
        }
        const d = await fs.stat(dst).catch(() => null);
        if (d && d.size === s.size && Math.abs(d.mtimeMs - s.mtimeMs) < 1) return;
        const tmp = dst + TMP;
        try {
          await fs.mkdir(path.dirname(dst), { recursive: true });
          await fs.copyFile(src, tmp, portable ? fs.constants.COPYFILE_EXCL : 0);
          await fs.utimes(tmp, s.atime, s.mtime);
          try { await fs.rename(tmp, dst); } catch { await fs.rm(dst, { force: true }); await fs.rename(tmp, dst); }
          copied += 1;
        } catch (e) {
          if (portable && e.code === 'EEXIST') throw new Error('Checkpoint staging file already exists');
          // Locked or changing right now (Windows): the next pass copies it. What was there stays.
          await fs.rm(tmp, { force: true }).catch(() => {});
          log(`data: mirror ${app}: ${rel} not copied this time (${e.code || e.message})`);
        }
      });

      // What left the source, or is excluded now, leaves the copy; empty folders go with it. A
      // SQLite snapshot the data home made beside a copied database stays.
      let deleted = 0;
      const sweep = async (d, rel) => {
        let entries = [];
        try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          const r = rel ? `${rel}/${e.name}` : e.name;
          const p = path.join(d, e.name);
          if (guide(r) || (e.isDirectory() && /^Agent$/i.test(r)) || checkpointFolder(app,r)) continue;
          if (e.isDirectory()) {
            if (portable && !portable.directories?.test(r)) continue;
            await sweep(p, r);
            if (!(await fs.readdir(p).catch(() => ['?'])).length) await fs.rmdir(p).catch(() => {});
          } else if ((!portable || portable.files.test(r)) && !want.has(r) && !(r.endsWith('.snapshot') && want.has(r.slice(0, -'.snapshot'.length)))) {
            await fs.rm(p, { force: true }).catch(() => {});
            deleted += 1;
          }
        }
      };
      await fs.mkdir(to, { recursive: true });
      await sweep(to, '');

      skipped.sort();
      if (skipped.join() !== status.skipped.join() && skipped.length) log(`data: mirror ${app}: ${skipped.length} file(s) over ${Math.round(maxBytes / 1e6)} MB not copied: ${skipped.slice(0, 3).join(', ')}`);
      Object.assign(status, { lastPass: new Date().toISOString(), files: want.size, bytes, copied, deleted, skipped, error: null });
      if (copied || deleted) log(`data: mirror ${app}: ${copied} copied, ${deleted} removed (${want.size} files)`);
      return { copied, deleted, skipped, files: want.size };
    } catch (e) {
      status.error = String(e.message || e);
      log(`data: mirror ${app}:`, status.error);
      throw e;
    }
  }

  return { app, from, status, pass };
}
