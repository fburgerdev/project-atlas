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
const asked = [];
const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const fakeHermes = async (url, opts) => {
  asked.push({ url, key: opts?.headers?.['x-hermes-key'] });
  const u = new URL(url);
  if (u.pathname === '/api/mail/since') return answer({ threads: [{ threadId: 't1', subject: 'Pilot', messages: [{ sent: false, text: 'Hallo' }] }], read: 1, skipped: 2 });
  if (u.pathname === '/api/mail/search') return answer([{ threadId: 't1', subject: 'Pilot', q: u.searchParams.get('q') }]);
  if (u.pathname === '/api/mail/thread/t1') return answer([{ messageId: 'm1', text: 'Hallo' }]);
  if (u.pathname === '/api/mail/attachment/m1/1') return answer({ name: 'Plan.pdf', type: 'application/pdf', data: Buffer.from('%PDF-').toString('base64'), mail: { threadId: 't1' } });
  return answer({ error: 'no such mail route' }, 404);
};

test('without the switch, mail is read from Gmail and needs the Google sign-in', () => {
  google.initGoogle({ ...base });
  assert.equal(google.mailViaHermes(), false);
  assert.equal(google.mailConnected(), false);
});

test('with "mail": "hermes", every read goes to Hermes in the shapes Gmail gave', async () => {
  google.initGoogle({ ...base, mail: 'hermes', hermes: { url: 'http://hermes.test:1/', key: 'k' } });
  hermes.initHermes({ ...base, mail: 'hermes', hermes: { url: 'http://hermes.test:1/', key: 'k' } }, { fetch: fakeHermes });
  assert.equal(google.mailConnected(), true, 'no Google sign-in needed to read');

  const since = await google.gmailSince(Date.UTC(2026, 11, 7));
  assert.equal(since.length, 1);
  assert.equal(since[0].threadId, 't1');
  assert.equal(since.read, 1);
  assert.equal(since.skipped, 2);
  assert.match(asked.at(-1).url, /^http:\/\/hermes\.test:1\/api\/mail\/since\?t=\d+$/);
  assert.equal(asked.at(-1).key, 'k');

  assert.equal((await google.gmailSearch({ query: 'in:sent after:1', max: 5 }))[0].q, 'in:sent after:1');
  assert.equal((await google.gmailReadThread({ threadId: 't1' }))[0].messageId, 'm1');
  const file = await google.gmailAttachment({ messageId: 'm1', part: '1' });
  assert.ok(Buffer.isBuffer(file.data));
  assert.equal(file.data.toString(), '%PDF-');
  assert.equal(file.mail.threadId, 't1');
});

test('Hermes down or refusing is an error that names Hermes, never a silent fallback', async () => {
  hermes.initHermes({ mail: 'hermes', hermes: { url: 'http://hermes.test:1' } }, { fetch: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(google.gmailSince(1), /Hermes not reachable at http:\/\/hermes\.test:1/);
  hermes.initHermes({ mail: 'hermes', hermes: { url: 'http://hermes.test:1' } }, { fetch: fakeHermes });
  await assert.rejects(google.gmailReadThread({ threadId: 'nope' }), /Hermes answered 404/);
});
