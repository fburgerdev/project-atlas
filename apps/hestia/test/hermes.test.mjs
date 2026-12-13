import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'app-ai-hermes-'));
process.env.APP_AI_DATA = data;
const google = await import('../server/google.js');
const hermes = await import('../server/hermes.js');
test.after(() => fs.rmSync(data, { recursive: true, force: true }));

const base = { google: { clientId: '', clientSecret: '' } };
process.env.ATLAS_GMAIL_ACCESS_DIR = data;
const keyFile = path.join(data, 'hestia.key');
const options = { ...base, mail: 'hermes', atlas: { url: 'http://127.0.0.1:4701' }, hermes: { url: 'http://localhost:4951/', key: 'local-key' } };
let current = 'first-account', allowed = true, status = 200;
const asked = [];
const fakeHermes = async (url, opts) => {
  const u = new URL(url);
  assert.equal(opts.redirect, 'error');
  if (u.pathname === '/api/gmail-access') {
    assert.equal(u.origin, options.atlas.url);
    assert.equal(opts.headers, undefined);
    return Response.json({ accounts: [{ account: current, grants: [
      { app: 'hestia', action: 'read', allowed }, { app: 'hermes', action: 'inbox-sync', allowed: true },
    ] }] });
  }
  assert.equal(u.origin, 'http://localhost:4951');
  if (u.pathname === '/api/mail/changes' && Number(u.searchParams.get('since')) === Number.MAX_SAFE_INTEGER) {
    if (status >= 400) return Response.json({ error: opts.headers.Authorization }, { status });
    return Response.json(status === 200 ? { gmailRead: { allowed: true, account: current } } : {});
  }
  asked.push({ u, headers: opts.headers });
  if (status >= 400) return Response.json({ error: opts.headers.Authorization }, { status });
  const result = u.pathname === '/api/mail/since' ? { threads: [{ threadId: 't1' }], read: 1, skipped: 2 }
    : u.pathname === '/api/mail/search' ? [{ q: u.searchParams.get('q') }]
    : u.pathname === '/api/mail/thread/t1' ? [{ messageId: 'm1' }]
    : { name: 'Plan.pdf', data: Buffer.from('%PDF-').toString('base64'), mail: { threadId: 't1' } };
  return Response.json(result, { headers: { 'X-Atlas-Gmail-Read': opts.headers.Authorization ? 'allowed' : 'denied' } });
};

test('legacy Gmail uses its own sign-in', () => {
  google.initGoogle(base);
  assert.equal(google.mailViaHermes(), false);
  assert.equal(google.mailConnected(), false);
});

test('managed Gmail reads use the service key and pinned account, independently of Google sign-in', async () => {
  google.initGoogle(options);
  hermes.initHermes(options, { fetch: fakeHermes });
  fs.writeFileSync(keyFile, 'local-hestia-A\n');
  assert.equal(google.mailConnected(), true);
  assert.equal(google.manageAccessUrl(), options.atlas.url + '/#connections/gmail?app=hestia');
  const since = await google.gmailSince(1);
  assert.deepEqual([since[0].threadId, since.read, since.skipped], ['t1', 1, 2]);
  hermes.initHermes(options, { fetch: (url, opts) => new URL(url).pathname === '/api/mail/since'
    ? Response.json({}) : fakeHermes(url, opts) });
  await assert.rejects(google.gmailSince(1), /Invalid Hermes mail history/);
  hermes.initHermes(options, { fetch: fakeHermes });
  assert.equal((await google.gmailSearch({ query: 'in:sent' }))[0].q, 'in:sent');
  const job = google.gmailJob();
  const account = await job();
  assert.equal((await google.gmailReadThread({ threadId: 't1', account }))[0].messageId, 'm1');
  fs.writeFileSync(keyFile, 'local-hestia-B\n');
  const file = await google.gmailAttachment({ messageId: 'm1', part: '1', account });
  assert.equal(file.data.toString(), '%PDF-');
  assert.deepEqual(asked.map(call => call.headers.Authorization), ['A', 'A', 'A', 'B'].map(v => 'Bearer local-hestia-' + v));
  for (const { headers } of asked) {
    assert.equal(headers['X-Atlas-Account'], account);
    assert.equal(headers['x-hermes-key'], 'local-key');
  }
  current = 'second-account';
  assert.equal(await job(), account);
  await assert.rejects(google.gmailAttachment({ messageId: 'm1', part: '1', account }), /account changed/);
  allowed = false;
  await assert.rejects(google.gmailSearch({ query: '' }), /access is unavailable/);
  assert.equal(asked.length, 4);
  allowed = true;
  status = 403;
  await assert.rejects(google.gmailReadThread({ threadId: 't1' }), { message: 'Hermes answered 403' });
  status = 204; // simulate an old Hermes that ignores delegated identity
  await assert.rejects(google.gmailReadThread({ threadId: 't1' }), /did not confirm/);
  status = 200;
  await hermes.whatsappSince(1);
  assert.deepEqual(asked.at(-1).headers, { 'x-hermes-key': 'local-key' });
  await hermes.inboxChanges(123, {});
  assert.equal(asked.at(-1).u.search, '?since=123&gmailSince=123');
  assert.equal(asked.at(-1).headers.Authorization, undefined);
  await hermes.waiting({ account: current });
  assert.equal(asked.at(-1).u.pathname, '/api/mail/waiting');
  await hermes.waitingDone('event', 'added', current);
  assert.equal(asked.at(-1).headers['X-Atlas-Account'], current);
  fs.unlinkSync(keyFile);
  await assert.rejects(google.gmailReadThread({ threadId: 't1' }), /key unavailable/);
  fs.writeFileSync(keyFile, 'local-hestia-C');
  await google.gmailReadThread({ threadId: 't1' });
  assert.equal(asked.at(-1).headers.Authorization, 'Bearer local-hestia-C');
});

test('secret-bearing calls reject off-device URLs and URL credentials', async () => {
  for (const url of ['https://outside.test', 'http://secret@localhost', 'http://localhost/path']) {
    hermes.initHermes({ ...options, hermes: { url } }, { fetch: fakeHermes });
    await assert.rejects(google.gmailReadThread({ threadId: 't1' }), { message: 'A local service URL is required' });
  }
});
