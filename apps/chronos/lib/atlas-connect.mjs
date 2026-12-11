// atlas-connect: how an app gets its connections from Atlas instead of logging in itself.
// Copy this one file into an app (no dependencies, Node 18+). Atlas writes the credentials onto the device,
// in ~/.config/atlas/connections/ (or ATLAS_CONNECTIONS_DIR), readable only by the user; this reads them.
//
//   import { connection, apiKey, accessToken } from './atlas-connect.mjs';
//   const key = apiKey('llm');                 // the API key of the first language-model connection
//   const token = await accessToken('google'); // a fresh Google access token, renewed when needed
//   const c = connection('google');            // the whole record (provider, email, scope …), or null
//
// A name is a connection id ('claude', 'google') or a capability ('llm', 'google'); a capability picks
// the first connection Atlas handed over for it. Files are read again on every call, so a change Atlas
// makes (a new key, a connection taken back) applies without restarting the app.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DIR = process.env.ATLAS_CONNECTIONS_DIR || path.join(os.homedir(), '.config', 'atlas', 'connections');
const read = (f) => { try { return JSON.parse(readFileSync(path.join(DIR, f), 'utf8')); } catch { return null; } };

export function connection(name) {
  const direct = /^[a-z0-9-]+$/.test(name) ? read(`${name}.json`) : null;
  if (direct) return direct;
  const ids = read('index.json')?.[name] || [];
  for (const id of ids) { const c = read(`${id}.json`); if (c) return c; }
  return null;
}

export function apiKey(name = 'llm') {
  const c = connection(name);
  if (!c) throw new Error(`Atlas has handed over no connection for "${name}" to this device`);
  if (c.type !== 'key') throw new Error(`"${name}" is not an API key connection`);
  return c.key;
}

const cache = new Map(); // id -> { token, expires }

export async function accessToken(name, fetchFn = fetch) {
  const c = connection(name);
  if (!c) throw new Error(`Atlas has handed over no connection for "${name}" to this device`);
  if (!c.refresh_token || !c.token_uri) throw new Error(`"${name}" is not a sign-in connection`);
  const hit = cache.get(c.id);
  if (hit && hit.refresh === c.refresh_token && hit.expires > Date.now() + 60_000) return hit.token;
  const res = await fetchFn(c.token_uri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.client_id, ...(c.client_secret ? { client_secret: c.client_secret } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`${c.name || c.id}: renewing the sign-in failed (${data.error || res.status}); sign in again in Atlas`);
  cache.set(c.id, { token: data.access_token, refresh: c.refresh_token, expires: Date.now() + (data.expires_in || 3600) * 1000 });
  return data.access_token;
}
