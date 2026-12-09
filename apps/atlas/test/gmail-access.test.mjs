import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGmailAccess, gmailAccessRoute } from '../gmail-access.mjs';
import { GOOGLE_SCOPES, GOOGLE_TOKEN_URI } from '../connections.mjs';

function fixture(t, connected = true, onRefresh) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-gmail-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const directory = path.join(root, 'identities');
  const connections = path.join(root, 'connections');
  fs.mkdirSync(connections);
  const connect = (refresh_token) => fs.writeFileSync(path.join(connections, 'google.json'), JSON.stringify({
    id: 'google', type: 'google', client_id: 'client', client_secret: 'private-client',
    refresh_token, email: 'florian@example.org', scope: GOOGLE_SCOPES.join(' '),
  }));
  if (connected) connect('first-private-refresh');
  const calls = [];
  const start = () => createGmailAccess({ directory, connections, request: async (url, opts) => {
    calls.push({ url, opts });
    if (url === GOOGLE_TOKEN_URI) onRefresh?.();
    return Response.json(url === GOOGLE_TOKEN_URI ? { access_token: 'private-access' } : { messages: [] });
  } });
  const access = start();
  const key = app => 'Bearer ' + fs.readFileSync(path.join(directory, app + '.key'), 'utf8');
  const hermes = { authorization: key('hermes') };
  const both = { ...hermes, 'x-atlas-delegate': key('hestia') };
  const account = access.status().accounts[0]?.account;
  return { access, account, hermes, both, calls, connect, start, connections, key };
}

test('existing handover keeps both workloads, secrets stay server-side and scopes stay intact', async t => {
  const { access, account, hermes, both, calls } = fixture(t);
  const details = access.status().accounts[0];
  assert.deepEqual(Object.keys(details).sort(), ['account','connection','email','grants']);
  assert.ok(details.grants.every(g => g.allowed));
  assert.doesNotMatch(JSON.stringify(details), /private/);
  const sync = { account, action: 'inbox-sync' };
  const read = { account, action: 'read', path: '/messages?q=in%3Ainbox' };
  assert.deepEqual(await access.operation(read, both), { messages: [] });
  await access.operation({ ...sync, method: 'POST', path: '/messages/1/modify', body: { removeLabelIds: ['UNREAD'] } }, hermes);
  await access.operation({ ...sync, method: 'POST', path: '/messages/1/trash' }, hermes);
  assert.equal(calls.filter(c => c.url === GOOGLE_TOKEN_URI).length, 1);
  assert.equal(calls[1].opts.headers.Authorization, 'Bearer private-access');
  assert.deepEqual(GOOGLE_SCOPES.map(s => s.split('/').pop()), ['gmail.readonly','gmail.compose','gmail.modify','calendar.events']);
});

test('both identities required for delegated reads, no delegated mutations or arbitrary destinations', async t => {
  const { access, account, hermes, both, calls } = fixture(t);
  const read = { account, action: 'read', path: '/messages' };
  for (const headers of [{}, hermes, { authorization: both['x-atlas-delegate'] }, { ...hermes, 'x-atlas-delegate': hermes.authorization }])
    await assert.rejects(access.operation({ ...read, app: 'hestia' }, headers), { status: 403 });
  for (const path of ['https://other.invalid/', '/../settings', '/messages?access_token=other', '/messages/1/send'])
    await assert.rejects(access.operation({ ...read, path }, both), { status: 403 });
  await assert.rejects(access.operation({ ...read, method: 'POST', path: '/messages/1/trash' }, both), { status: 403 });
  assert.equal(calls.length, 0);
});

test('grant changes survive restart, cached tokens never bypass revocation or account switches', async t => {
  const { access, account, hermes, both, connect, start, calls, connections } = fixture(t);
  const sync = { account, action: 'inbox-sync', path: '/messages' };
  await access.operation(sync, hermes);
  access.setGrant({ account, app: 'hestia', action: 'read', allowed: false });
  await assert.rejects(start().operation({ ...sync, action: 'read' }, both), { status: 403 });
  await access.operation(sync, hermes);
  access.setGrant({ account, app: 'hermes', action: 'inbox-sync', allowed: false });
  const before = calls.length;
  await assert.rejects(access.operation(sync, hermes), { status: 403 });
  assert.equal(calls.length, before);
  access.setGrant({ account, app: 'hermes', action: 'inbox-sync', allowed: true });
  connect('replacement-private-refresh');
  const next = access.status().accounts[0];
  assert.notEqual(next.account, account);
  assert.ok(next.grants.every(g => !g.allowed));
  assert.throws(() => access.setGrant({ account, app: 'hestia', action: 'read', allowed: true }), { status: 409 });
  await assert.rejects(access.operation(sync, hermes), { status: 403 });
  await assert.rejects(access.operation({ ...sync, account: next.account }, hermes), { status: 403 });
  fs.unlinkSync(path.join(connections, 'google.json'));
  assert.deepEqual(access.status(), { accounts: [] });
});

test('first handover after migration requires an explicit grant; refresh-time replacement fails closed', async t => {
  let replace;
  const { access, hermes, calls, connect } = fixture(t, false, () => replace());
  connect('first');
  const { account, grants } = access.status().accounts[0];
  assert.ok(grants.every(g => !g.allowed));
  access.setGrant({ account, app: 'hermes', action: 'inbox-sync', allowed: true });
  replace = () => connect('second');
  await assert.rejects(access.operation({ account, action: 'inbox-sync', path: '/messages' }, hermes), { status: 403 });
  assert.equal(calls.length, 1);
});

test('UI grant mutation requires matching loopback Host, Origin and JSON', async t => {
  const { access, account } = fixture(t);
  const grant = { account, app: 'hestia', action: 'read', allowed: false };
  const run = headers => gmailAccessRoute(access, { method: 'POST', headers }, {}, '/api/gmail-access/grant',
    4700, () => JSON.stringify(grant), (_, status) => status);
  const local = { host: 'localhost:4700', origin: 'http://localhost:4700', 'content-type': 'application/json' };
  assert.equal(await run({ ...local, origin: 'http://elsewhere.invalid' }), 403);
  assert.equal(await run({ ...local, host: 'elsewhere.invalid' }), 403);
  assert.equal(await run({ ...local, origin: undefined }), 403);
  assert.equal(await run({ ...local, 'content-type': 'text/plain' }), 400);
  assert.equal(await run(local), 200);
});

test('Athena proof is valid only for Hermes checks and exact GET message evidence', async t => {
  const { access, account, hermes, both, calls, key } = fixture(t);
  const proof = { ...hermes, 'x-atlas-athena': key('athena').slice('Bearer '.length) };
  const input = { account, action: 'inbox-sync', path: '/messages/m1?format=full' };
  await access.operation(input, proof);
  const before = calls.length;
  for (const path of ['/messages', '/threads/t1', '/messages/m1/attachments/part']) {
    await assert.rejects(access.operation({ ...input, path }, proof), { status: 403 });
  }
  await assert.rejects(access.operation({ ...input, method: 'POST', path: '/messages/m1/trash' }, proof), { status: 403 });
  await assert.rejects(access.operation({ ...input, action: 'read' }, { ...proof, ...both }), { status: 403 });
  await assert.rejects(access.operation(input, { ...hermes, 'x-atlas-athena': 'wrong' }), { status: 403 });
  assert.equal(calls.length, before);
});
