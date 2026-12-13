// The guard: nothing sensitive reaches the data repo. It runs in the data home between `git add -A` and
// every commit, on each file that is new or changed since main, so one choke point covers checkpoints,
// day commits, "Save now" and restores, for every app and every mirror, including ones not built yet.
//
// A file the guard stops is taken out of the index and added to the clone's local exclude list
// (.git/info/exclude, never pushed), so it is not tried again, and it is listed in the Data view with
// its reason. It stays where it is on disk: the guard only keeps it out of git. The rest of the commit goes on.
//
// What it looks at:
//   name      password exports, key and certificate files, .env, key stores
//   document  personal documents and media (PDF, images, office files, CSV, archives) in any app folder
//             except the brain's (`mnemo`), whose own rules cover what it keeps
//   content   a private key, an API token, an age key, an IBAN inside a text file
//   size      a file GitHub would refuse (over 95 MB)
// Encrypted `.age` files always pass. `guardAllow` in Atlas's config.json (gitignore-like patterns,
// relative to the repo: "apps/foo/logo.png", "apps/foo/images/") lets a file through that is meant to be there.

import { excludeMatcher } from './mirror.mjs';

export const MAX_BYTES = 95 * 1000 * 1000;
export const TEXT_LIMIT = 2 * 1000 * 1000;

const NAME = [
  [/(^|\/)[^/]*passw(or)?d[^/]*\.(csv|txt|json|xlsx?)$/i, 'a password export'],
  [/(^|\/)(logins?|credentials?)[^/]*\.(csv|txt)$/i, 'a login export'],
  [/\.(pem|key|pfx|p12|jks|keystore|kdbx|agekey|ppk)$/i, 'a key or certificate file'],
  [/(^|\/)(id_rsa|id_ed25519|id_ecdsa)(\.pub)?$/, 'an SSH key'],
  [/(^|\/)\.env(\.[^/]*)?$/, 'an environment file with secrets'],
  [/(^|\/)(\.netrc|\.npmrc|\.pypirc)$/, 'a file with credentials'],
  // A linked-device login (Hermes's WhatsApp keys in whatsapp-auth/): whoever has it reads the account.
  [/(^|\/)[^/]*[-_]auth(_info[^/]*)?\//i, 'a login session (linked-device keys)'],
];

const DOCUMENT = /\.(pdf|png|jpe?g|heic|webp|gif|bmp|tiff?|docx?|xlsx?|pptx?|odt|ods|csv|zip|7z|rar|tar|gz|mp4|mov|mkv|mp3|m4a|wav)$/i;

const CONTENT = [
  [/-----BEGIN ((RSA|EC|DSA|OPENSSH|PGP|ENCRYPTED) )?PRIVATE KEY/, 'a private key'],
  [/AGE-SECRET-KEY-1[A-Z0-9]{20,}/, 'an age secret key'],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/, 'an Anthropic API key'],
  [/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/, 'an API key'],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/, 'a GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}/, 'a GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS key'],
  [/\bxox[abprs]-[A-Za-z0-9-]{20,}/, 'a Slack token'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
  [/\b(GOCSPX-[A-Za-z0-9_-]{20,}|1\/\/0[A-Za-z0-9_-]{40,})/, 'a Google client secret or refresh token'],
  [/\bDE\d{2}(?:[ ]?\d{4}){4}[ ]?\d{2}\b/, 'an IBAN'],
];

export function inspectText(text) {
  for (const [re, why] of CONTENT) if (re.test(text)) return `contains ${why}`;
  return null;
}

// The first reason a file must not be saved, or null. `read(max)` gives the file's first bytes as a Buffer.
export function inspect(rel, { size = 0, read = () => null, allow = () => false, documentsOk = () => false } = {}) {
  if (/^apps\/lyra\/.*(?:\.local\.json(?:\.tmp)?|\.(?:db|sqlite)-(?:wal|shm|journal))$/i.test(rel))
    return 'a device-local Lyra credential or SQLite sidecar';
  if (/\.age$/i.test(rel)) return null; // encrypted: meant to be saved
  if (allow(rel)) return null;
  for (const [re, why] of NAME) if (re.test(rel)) return why;
  if (size > MAX_BYTES) return 'over GitHub\'s size limit (95 MB)';
  if (DOCUMENT.test(rel) && !documentsOk(rel)) return 'a personal document or media file (documents belong encrypted in the vault, not in app data)';
  if (size > 0 && size <= TEXT_LIMIT && !/\.snapshot$/i.test(rel)) {
    const buf = read(TEXT_LIMIT);
    if (buf && !buf.subarray(0, 8000).includes(0)) {
      return inspectText(buf.toString('utf8'));
    }
  }
  return null;
}

// Apps whose own rules decide what documents they keep.
export const DOCUMENT_APPS = new Set(['mnemo']);

export function makeCheck({ allow = [], documentApps = DOCUMENT_APPS } = {}) {
  const allowed = excludeMatcher(allow);
  const documentsOk = (rel) => documentApps.has(rel.split('/')[1]) && rel.startsWith('apps/');
  return (rel, size, read) => inspect(rel, { size, read, allow: allowed, documentsOk });
}
