// Spotify Web API, as of the February 2026 changes: POST /me/playlists, /playlists/{id}/items,
// search limit 10, GET /me/tracks and /me/player/recently-played kept. Login is the
// Authorization Code flow with PKCE, so the app only needs a Client ID (no secret).
// A Development Mode app needs its owner to have Premium.
import crypto from 'node:crypto';
import { getKv, setKv } from './db.js';

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
export const SCOPES = ['playlist-modify-private', 'playlist-read-private', 'user-library-read', 'user-library-modify', 'user-read-recently-played',
  // Hörspiele tab: control Spotify devices, and the page as its own player (Web Playback SDK).
  'user-read-playback-state', 'user-modify-playback-state', 'streaming', 'user-read-email', 'user-read-private'];

// True when the login predates a scope the app now needs (then "Connect Spotify" again).
export function missingScopes(db) {
  const t = getKv(db, 'spotify_tokens');
  if (!t?.refresh) return [];
  const have = new Set(String(t.scope || '').split(/\s+/));
  return SCOPES.filter(s => !have.has(s));
}
const MARKET = 'DE';

const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const redirectUri = publicUrl => publicUrl.replace(/\/$/, '') + '/api/spotify/callback';

export function loginUrl(db, publicUrl) {
  const clientId = getKv(db, 'spotify_client_id');
  if (!clientId) throw new Error('Set the Spotify Client ID first');
  const verifier = b64url(crypto.randomBytes(48));
  const state = b64url(crypto.randomBytes(16));
  setKv(db, 'spotify_pkce', { verifier, state });
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const q = new URLSearchParams({
    client_id: clientId, response_type: 'code', redirect_uri: redirectUri(publicUrl),
    code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES.join(' '), state,
  });
  return `${ACCOUNTS}/authorize?${q}`;
}

async function tokenRequest(params) {
  const res = await fetch(`${ACCOUNTS}/api/token`, {
    signal: AbortSignal.timeout(15000),
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Spotify login: ${body.error_description || body.error || res.status}`);
  return body;
}

function saveTokens(db, t) {
  const old = getKv(db, 'spotify_tokens', {});
  setKv(db, 'spotify_tokens', {
    access: t.access_token,
    refresh: t.refresh_token || old.refresh,
    expires: Date.now() + (t.expires_in - 60) * 1000,
    scope: t.scope || old.scope,
  });
}

export async function finishLogin(db, publicUrl, { code, state }) {
  const pkce = getKv(db, 'spotify_pkce');
  if (!pkce || pkce.state !== state) throw new Error('Spotify login: the state did not match, try again');
  saveTokens(db, await tokenRequest({
    grant_type: 'authorization_code', code, redirect_uri: redirectUri(publicUrl),
    client_id: getKv(db, 'spotify_client_id'), code_verifier: pkce.verifier,
  }));
  setKv(db, 'spotify_pkce', null);
  const me = await api(db, 'GET', '/me');
  setKv(db, 'spotify_user', { id: me.id, name: me.display_name || me.id });
}

export const connected = db => Boolean(getKv(db, 'spotify_tokens')?.refresh);

export async function accessToken(db) {
  const t = getKv(db, 'spotify_tokens');
  if (!t?.refresh) throw new Error('Spotify is not connected');
  if (t.access && t.expires > Date.now()) return t.access;
  saveTokens(db, await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: getKv(db, 'spotify_client_id') }));
  return getKv(db, 'spotify_tokens').access;
}

export async function api(db, method, path, body, { tries = 3, timeout } = {}) {
  const res = await fetch(path.startsWith('http') ? path : API + path, {
    method,
    signal: timeout ? AbortSignal.timeout(timeout) : undefined,
    headers: { authorization: `Bearer ${await accessToken(db)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 429 && tries > 1) {
    const wait = Math.min(60, Number(res.headers.get('retry-after') || 5));
    await new Promise(r => setTimeout(r, wait * 1000));
    return api(db, method, path, body, { tries: tries - 1 });
  }
  if (res.status === 204) return {};
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Spotify ${res.status} on ${method} ${path.replace(API, '')}: ${data.error?.message || ''}`);
    if (res.status === 429) err.retryAfter = (Number(res.headers.get('retry-after')) || 5) * 1000;
    err.status = res.status;
    throw err;
  }
  return data;
}

// The playlist item object was renamed in February 2026 (track -> item); accept both.
const itemTrack = it => it?.item || it?.track || null;

export function trackInfo(t) {
  return {
    id: t.id,
    uri: t.uri,
    title: t.name,
    artists: (t.artists || []).map(a => a.name),
    isrc: t.external_ids?.isrc || null,
  };
}

async function pages(db, firstPath, max) {
  const out = [];
  let next = firstPath;
  while (next && out.length < max) {
    const page = await api(db, 'GET', next);
    out.push(...(page.items || []));
    next = page.next;
  }
  return out;
}

export async function savedTracks(db, max = 5000) {
  return (await pages(db, '/me/tracks?limit=50', max)).map(itemTrack).filter(Boolean).map(trackInfo);
}

export async function ownPlaylists(db) {
  const user = getKv(db, 'spotify_user');
  const lists = await pages(db, '/me/playlists?limit=50', 500);
  return lists.filter(p => p && (!user || p.owner?.id === user.id));
}

export async function playlistTracks(db, playlistId, max = 2000) {
  return (await pages(db, `/playlists/${playlistId}/items?limit=50`, max))
    .map(itemTrack).filter(t => t && t.type !== 'episode' && t.id).map(trackInfo);
}

export async function recentlyPlayed(db) {
  const r = await api(db, 'GET', '/me/player/recently-played?limit=50');
  return (r.items || []).map(it => ({ ...trackInfo(itemTrack(it)), playedAt: it.played_at }));
}

const clean = s => String(s).replace(/\(.*?\)|\[.*?\]|"/g, '').trim();

export async function findTrack(db, { isrc, title, artist }) {
  if (isrc) {
    const r = await api(db, 'GET', `/search?type=track&limit=1&market=${MARKET}&q=${encodeURIComponent('isrc:' + isrc)}`);
    if (r.tracks?.items?.[0]) return trackInfo(r.tracks.items[0]);
  }
  const r = await api(db, 'GET', `/search?type=track&limit=3&market=${MARKET}&q=${encodeURIComponent(`track:${clean(title)} artist:${clean(artist)}`)}`);
  const hit = (r.tracks?.items || []).find(t => t.artists?.some(a => a.name.toLowerCase() === String(artist).toLowerCase()));
  return hit ? trackInfo(hit) : null;
}

// The "Discovery" playlist: found by its stored id, else made (private).
export async function discoveryPlaylist(db, name) {
  const id = getKv(db, 'spotify_playlist_id');
  if (id) {
    try { await api(db, 'GET', `/playlists/${id}?fields=id`); return id; }
    catch (e) { if (e.status !== 404) throw e; }
  }
  const p = await api(db, 'POST', '/me/playlists', {
    name, public: false,
    description: 'New every morning at 6: songs you might like and don\'t know yet. Save what you like; delete what you don\'t.',
  });
  setKv(db, 'spotify_playlist_id', p.id);
  setKv(db, 'spotify_playlist_url', p.external_urls?.spotify || `https://open.spotify.com/playlist/${p.id}`);
  return p.id;
}

// Liked Songs. Since February 2026: PUT/DELETE /me/library?uris=... (at most 40 URIs).
export async function saveToLibrary(db, uris) {
  await api(db, 'PUT', `/me/library?uris=${encodeURIComponent(uris.slice(0, 40).join(','))}`);
}
export async function removeFromLibrary(db, uris) {
  await api(db, 'DELETE', `/me/library?uris=${encodeURIComponent(uris.slice(0, 40).join(','))}`);
}

export async function replacePlaylist(db, playlistId, uris, description) {
  await api(db, 'PUT', `/playlists/${playlistId}/items`, { uris: uris.slice(0, 100) });
  if (description) await api(db, 'PUT', `/playlists/${playlistId}`, { description }).catch(() => {});
}
