// Device-local grants and service identities. Nothing under this directory belongs in a data home.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { GOOGLE_TOKEN_URI, validSecret } from './connections.mjs';

const actions = { hermes: 'inbox-sync', hestia: 'read' };
const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me';
const fail = (status, message) => Object.assign(new Error(message), { status });
const denied = () => fail(403, 'Gmail access denied');
function read(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function atomic(file, data) {
  const temp = file + '.' + randomUUID();
  fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, file);
}

export function createGmailAccess({ directory, connections, request = fetch }) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stateFile = path.join(directory, 'grants.json');
  function current() {
    // Match atlas-connect's preferred Google credential, including old capability indexes.
    const ids = ['google', ...(read(path.join(connections, 'index.json'))?.google || [])];
    for (const id of ids) {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) continue;
      const c = read(path.join(connections, id + '.json'));
      if (!c) continue;
      if (c.type !== 'google' || !validSecret(c)) return null;
      const account = createHash('sha256').update(JSON.stringify([id, c.client_id, c.refresh_token, c.email || ''])).digest('hex');
      return { account, connection: id, email: c.email || '', c };
    }
    return null;
  }

  // Snapshot once. Future handovers start denied, even if they reuse google.json.
  if (!fs.existsSync(stateFile)) {
    const existing = current();
    atomic(stateFile, existing ? { [existing.account]: { hermes: true, hestia: true } } : {});
  }
  for (const app of [...Object.keys(actions), 'athena']) {
    const file = path.join(directory, app + '.key');
    if (!fs.existsSync(file)) fs.writeFileSync(file, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 });
  }

  function grants(account) {
    return read(stateFile)?.[account] || {};
  }
  function status() {
    const a = current();
    return { accounts: a ? [{ account: a.account, connection: a.connection, email: a.email,
      grants: Object.entries(actions).map(([app, action]) => ({ app, action, allowed: grants(a.account)[app] === true })) }] : [] };
  }
  function setGrant({ account, app, action, allowed }) {
    if (!Object.hasOwn(actions, app) || actions[app] !== action || typeof allowed !== 'boolean') throw fail(400, 'Invalid grant');
    if (current()?.account !== account || !account) throw fail(409, 'Account changed');
    const state = read(stateFile);
    const prior = state[account] || {};
    if ((prior[app] === true) !== allowed) {
      state[account] = { ...prior, [app]: allowed, revisions: { ...prior.revisions, [app]: randomUUID() } };
    }
    atomic(stateFile, state);
    return status();
  }
  function authenticate(app, header) {
    const key = fs.readFileSync(path.join(directory, app + '.key'), 'utf8').trim();
    const expected = Buffer.from('Bearer ' + key);
    const supplied = Buffer.from(header || '');
    if (key.length !== 43 || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw denied();
  }
  function authorize({ account, action, revision }, headers) {
    authenticate('hermes', headers.authorization);
    const a = current();
    if (!a || a.account !== account) throw denied();
    const g = grants(account);
    if (g.hermes !== true) throw denied();
    if (headers['x-atlas-athena'] !== undefined) {
      if (action !== actions.hermes) throw denied();
      authenticate('athena', 'Bearer ' + headers['x-atlas-athena']);
    }
    if (action === actions.hestia) {
      authenticate('hestia', headers['x-atlas-delegate']);
      if (g.hestia !== true) throw denied();
    } else if (action !== actions.hermes || headers['x-atlas-delegate'] !== undefined) throw denied();
    const stamp = [g.revisions?.hermes || 'initial', ...(action === actions.hestia ? [g.revisions?.hestia || 'initial'] : [])].join('/');
    if (revision !== undefined && stamp !== revision) throw denied();
    return { ...a, revision: stamp };
  }

  let cache;
  async function operation(input, headers) {
    const a = authorize(input, headers);
    const { path: target, method = 'GET', body } = input;
    if (typeof target !== 'string' || target.length > 16384) throw fail(400, 'Invalid Gmail path');
    const endpoint = target.split('?')[0];
    const query = new URLSearchParams(target.slice(endpoint.length + 1));
    const allowedParams = ['q', 'maxResults', 'pageToken', 'format', 'metadataHeaders'];
    if ([...query.keys()].some((key) => !allowedParams.includes(key))) throw denied();
    const get = method === 'GET' && body === undefined && (/^\/messages(?:\/[\w-]+(?:\/attachments\/[\w-]+)?)?$/.test(endpoint) || /^\/threads\/[\w-]+$/.test(endpoint));
    if (headers['x-atlas-athena'] !== undefined && !(get && /^\/messages\/[\w-]+$/.test(endpoint))) throw denied();
    const post = input.action === actions.hermes && method === 'POST' && !target.includes('?');
    const mark = post && /^\/messages\/[\w-]+\/modify$/.test(endpoint) && JSON.stringify(body) === '{"removeLabelIds":["UNREAD"]}';
    const trash = post && /^\/messages\/[\w-]+\/trash$/.test(endpoint) && body === undefined;
    if (!get && !mark && !trash) throw denied();
    if (!cache || cache.account !== a.account || cache.expires < Date.now() + 60_000) {
      const { refresh_token, client_id, client_secret } = a.c;
      const res = await request(GOOGLE_TOKEN_URI, { method: 'POST', redirect: 'error',
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token, client_id, client_secret }) });
      const token = res.ok && await res.json();
      if (!token?.access_token) throw fail(502, 'Google credential refresh failed');
      cache = { account: a.account, token: token.access_token, expires: Date.now() + (Number(token.expires_in) || 3600) * 1000 };
    }
    authorize({ ...input, revision: a.revision }, headers); // The handover or grants may have changed during refresh.
    const res = await request(gmail + target, { method, redirect: 'error', headers: { Authorization: 'Bearer ' + cache.token,
      ...(mark ? { 'Content-Type': 'application/json' } : {}) }, ...(mark ? { body: JSON.stringify(body) } : {}) });
    if (!res.ok) throw fail(res.status, 'Google Gmail operation failed');
    const result = res.status === 204 ? {} : await res.json();
    authorize({ ...input, revision: a.revision }, headers);
    return result;
  }
  return { status, setGrant, authorize, operation };
}

export async function gmailAccessRoute(access, req, res, p, port, readBody, send) {
  const host = req.headers.host;
  if (!['localhost:' + port, '127.0.0.1:' + port].includes(host) ||
      (req.headers.origin !== undefined && req.headers.origin !== 'http://' + host))
    return send(res, 403, { error: 'Local Atlas origin required' });
  try {
    if (p === '/api/gmail-access' && req.method === 'GET') return send(res, 200, access.status());
    if (req.method !== 'POST' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
      return send(res, 400, { error: 'JSON POST required' });
    let input;
    try { input = JSON.parse(await readBody(req)); } catch {}
    if (!input || typeof input !== 'object') return send(res, 400, { error: 'Object required' });
    if (p === '/api/gmail-access/grant') {
      if (req.headers.origin !== 'http://' + host || req.headers.authorization) return send(res, 403, { error: 'Atlas UI origin required' });
      return send(res, 200, access.setGrant(input));
    }
    if (p === '/api/gmail-access/check') {
      const { revision } = access.authorize(input, req.headers);
      return send(res, 200, { allowed: true, ...(input.versioned && { revision }) });
    }
    if (p === '/api/gmail-access/request') return send(res, 200, await access.operation(input, req.headers));
    return send(res, 404, { error: 'Unknown Gmail access route' });
  } catch (e) {
    return send(res, e.status || 503, { error: e.status ? e.message : 'Local Gmail access unavailable' });
  }
}
