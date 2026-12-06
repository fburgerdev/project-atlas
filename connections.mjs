// The connection broker's pure parts: what a stored credential looks like, the file a device gets,
// the script that puts or takes back those files over SSH, and Google's sign-in URLs.
//
// Stored (encrypted, in data-atlas secrets/<id>.age):
//   key:    { type: 'key', key }
//   google: { type: 'google', client_id, client_secret, refresh_token, scope, email }
// On a device, ~/.config/atlas/connections/<id>.json (mode 600), plus index.json: { capability: [ids…] }.
// Apps read them with client/atlas-connect.mjs.

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/calendar.events',
];
export const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';

export { kindOf } from './public/model.js';

export const secretPath = (id) => `secrets/${id}.age`;

export function validSecret(s) {
  if (!s || typeof s !== 'object') return false;
  if (s.type === 'key') return typeof s.key === 'string' && s.key.length > 8;
  if (s.type === 'google') return ['client_id', 'client_secret', 'refresh_token'].every((k) => typeof s[k] === 'string' && s[k]);
  return false;
}

// The file a device gets for one connection.
export function deviceFile(conn, secret) {
  const base = { id: conn.id, name: conn.name, provides: conn.provides, type: secret.type, written: new Date().toISOString(), by: 'Atlas' };
  if (secret.type === 'key') return { ...base, provider: conn.id, key: secret.key };
  if (secret.type === 'google') {
    return { ...base, provider: 'google', token_uri: GOOGLE_TOKEN_URI, client_id: secret.client_id, client_secret: secret.client_secret,
      refresh_token: secret.refresh_token, scope: secret.scope || '', email: secret.email || '' };
  }
  throw new Error('unknown credential type');
}

// index.json for a device: for each capability, the connections it holds that provide it.
export function deviceIndex(registry, deviceId) {
  const index = {};
  for (const c of registry.connections) {
    if (!(c.handedTo || []).includes(deviceId)) continue;
    (index[c.provides] ||= []).push(c.id);
  }
  return index;
}

const ID = /^[a-z0-9][a-z0-9-]*$/;
const b64 = (obj) => Buffer.from(JSON.stringify(obj, null, 2) + '\n', 'utf8').toString('base64');

// Bash run on the device over SSH: writes `put` files, deletes `remove` ones, rewrites index.json.
// The values travel base64-encoded inside the script on stdin, never as arguments.
export function handoverScript({ put = [], remove = [], index }) {
  for (const p of put) if (!ID.test(p.id)) throw new Error('bad connection id');
  for (const id of remove) if (!ID.test(id)) throw new Error('bad connection id');
  return `set -eu
umask 077
d="$HOME/.config/atlas/connections"
mkdir -p "$d"
chmod 700 "$d"
${put.map((p) => `echo '${b64(p.file)}' | base64 -d > "$d/${p.id}.json.tmp" && mv "$d/${p.id}.json.tmp" "$d/${p.id}.json"
echo "ATLAS:STEP ${p.id}: handed over"`).join('\n')}
${remove.map((id) => `rm -f "$d/${id}.json"
echo "ATLAS:STEP ${id}: taken back"`).join('\n')}
echo '${b64(index)}' | base64 -d > "$d/index.json"
echo "ATLAS:DONE 0 -"
`;
}

export function googleAuthUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: GOOGLE_SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent', state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}
