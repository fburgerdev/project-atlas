// A note's history, read from the vault's git without touching it: `--no-optional-locks`, so
// not even the index is refreshed. Mnemo never writes git (Atlas does); this is reading.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SHA = /^[0-9a-f]{7,40}$/;

function git(dir, args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['--no-optional-locks', '-C', dir, ...args], { windowsHide: true, maxBuffer: 20_000_000, timeout: 20_000 }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

const safePath = (rel) => typeof rel === 'string' && rel && !rel.startsWith('/') && !rel.split('/').includes('..') && !rel.split('/').includes('.git');

// The vault is a repo of its own (Hestia's clone of fburgerdev/brain) or a folder inside one
// (apps/mnemo in data-project-atlas), so the .git may sit in a parent folder.
export function hasGit(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return true;
    if (path.dirname(d) === d) return false;
  }
}

// The commits that changed a note, newest first, following renames.
export async function historyOf(dir, rel, { limit = 30 } = {}) {
  if (!safePath(rel) || !hasGit(dir)) return [];
  const out = await git(dir, ['log', '--follow', `-n${Math.max(1, Math.min(200, limit))}`, '--format=%H%x09%aI%x09%an%x09%s', '--', rel]).catch(() => '');
  return out.split('\n').filter(Boolean).map((line) => {
    const [sha, date, author, ...subject] = line.split('\t');
    return { sha, date, author, subject: subject.join('\t') };
  });
}

// The note as it was at a commit (`./` keeps the path relative to the vault, not the repo root); null if it did not exist there under that path.
export async function versionOf(dir, rel, sha) {
  if (!safePath(rel) || !SHA.test(String(sha)) || !hasGit(dir)) return null;
  return git(dir, ['show', `${sha}:./${rel}`]).catch(() => null);
}
