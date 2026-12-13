import { AsyncLocalStorage } from 'node:async_hooks';
import { jsonExchange } from '../inspector.mjs';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const active = new AsyncLocalStorage();
const fail = (status, msg) => Object.assign(new Error(msg), { status });
export const denied = () => fail(403, 'Personal Gmail access denied');
function origin() {
  const url = new URL(process.env.ATLAS_URL || 'http://127.0.0.1:' + (process.env.ATLAS_PORT || 4700));
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.username || url.password)
    throw fail(503, 'Local Atlas required');
  return url.origin;
}
export const settingsURL = () => origin() + '/#connections/gmail?app=hermes';

function serviceKey() {
  const dir = process.env.ATLAS_GMAIL_ACCESS_DIR || path.join(os.homedir(), '.config', 'atlas', 'gmail-access');
  try { return readFileSync(path.join(dir, 'hermes.key'), 'utf8').trim(); }
  catch { throw fail(503, 'Local Atlas service credential unavailable'); }
}
async function call(route, payload, scope) {
  const headers = payload && { 'Content-Type': 'application/json', Authorization: 'Bearer ' + serviceKey(),
    ...(scope?.delegate !== undefined && { 'X-Atlas-Delegate': scope.delegate }),
    ...(scope?.athena !== undefined && { 'X-Atlas-Athena': scope.athena }) };
  let exchange;
  try {
    const operation = route === '' ? 'accounts' : route === '/check' ? 'grant' : 'broker';
    exchange = await jsonExchange(operation, () => fetch(origin() + '/api/gmail-access' + route, { redirect: 'error', signal: AbortSignal.timeout(60000),
      ...(payload && { method: 'POST', headers, body: JSON.stringify(payload) }) }),payload);
  } catch { throw fail(503, 'Local Atlas unavailable'); }
  const {response:res,data,parseError} = exchange;
  if (!res.ok) throw fail(res.status, res.status === 403 ? 'Personal Gmail access denied' : 'Atlas Gmail request failed');
  if (parseError) throw parseError;
  return data;
}
export async function currentAccount() {
  const { accounts } = await call('');
  return accounts?.[0]?.account || null;
}
export function syncScope(account) { return { account, action: 'inbox-sync' }; }
export function readScope(headers) {
  return { account: headers['x-atlas-account'], action: 'read', delegate: headers.authorization || '' };
}
export async function check(scope) {
  if (!scope?.account || (scope.action === 'read' && !scope.delegate)) throw denied();
  const result = await call('/check', { account: scope.account, action: scope.action, versioned: true, revision: scope.revision }, scope);
  if (result?.allowed !== true) throw denied();
  return result.revision;
}
export async function withGmail(scope, work) {
  const pinned = { ...scope, revision: await check(scope) };
  const result = await active.run(pinned, work);
  await check(pinned);
  return result;
}
export function api(target, options = {}) {
  const scope = active.getStore();
  if (!scope) throw denied();
  return call('/request', { path: target, method: options.method, body: options.body, account: scope.account,
    action: scope.action, revision: scope.revision }, scope);
}

export const verifyActive = () => check(active.getStore());
