import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as mail from '../lib/mailread.mjs';

const b64 = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
const h = (o) => Object.entries(o).map(([name, value]) => ({ name, value }));
const T0 = Date.UTC(2026, 11, 7, 8);

const msgs = {
  m1: { id: 'm1', threadId: 't1', internalDate: String(T0 + 1000), labelIds: ['INBOX'], payload: { headers: h({ From: 'Sarah <sarah@stw.de>', To: 'me@x', Subject: 'Pilot', Date: 'Mon' }), mimeType: 'multipart/mixed', parts: [
    { partId: '0', mimeType: 'text/plain', body: { data: b64('Hallo Florian') } },
    { partId: '1', mimeType: 'application/pdf', filename: 'Plan.pdf', headers: h({ 'Content-Disposition': 'attachment' }), body: { attachmentId: 'att1', size: 5 } },
  ] } },
  m2: { id: 'm2', threadId: 't1', internalDate: String(T0 + 2000), labelIds: ['SENT'], payload: { headers: h({ From: 'me@x', To: 'sarah@stw.de', Subject: 'Re: Pilot' }), mimeType: 'text/plain', body: { data: b64('Danke') } } },
  m3: { id: 'm3', threadId: 't3', internalDate: String(T0 + 3000), labelIds: ['INBOX'], payload: { headers: h({ From: 'X <noreply@x.com>', Subject: 'Code' }), mimeType: 'text/plain', body: { data: b64('123') } } },
  old: { id: 'old', threadId: 't0', internalDate: String(T0 - 1), labelIds: ['INBOX'], payload: { headers: h({ From: 'a@b.c' }), mimeType: 'text/plain', body: { data: b64('old') } } },
};

mail.setApi(async (url) => {
  if (url.startsWith('/messages?')) {
    const q = new URLSearchParams(url.split('?')[1]).get('q');
    return { messages: (q.startsWith('after:') ? ['m3', 'm2', 'm1', 'old'] : ['m1']).map((id) => ({ id })) };
  }
  let m = /^\/messages\/(\w+)\/attachments\/(\w+)$/.exec(url);
  if (m) return { data: b64('%PDF-') };
  m = /^\/messages\/(\w+)/.exec(url);
  if (m) return { ...msgs[m[1]], snippet: 'snip' };
  m = /^\/threads\/(\w+)/.exec(url);
  if (m) return { messages: Object.values(msgs).filter((x) => x.threadId === m[1]) };
  throw new Error(`unexpected ${url}`);
});

test('since groups by thread, keeps Sent, drops automated and older mail', async () => {
  const r = await mail.since(T0);
  assert.equal(r.read, 2);
  assert.equal(r.skipped, 1);
  assert.equal(r.threads.length, 1);
  assert.deepEqual(r.threads[0].messages.map((x) => [x.sent, x.text]), [[false, 'Hallo Florian'], [true, 'Danke']]);
  assert.equal(r.threads[0].subject, 'Pilot');
});

test('readThread lists attachments by part; attachment returns base64 bytes', async () => {
  const t = await mail.readThread({ threadId: 't1' });
  assert.equal(t.length, 2);
  assert.deepEqual(t[0].attachments, [{ part: '1', name: 'Plan.pdf', type: 'application/pdf', size: 5 }]);
  const a = await mail.attachment({ messageId: 'm1', part: '1' });
  assert.equal(Buffer.from(a.data, 'base64').toString(), '%PDF-');
  assert.equal(a.mail.threadId, 't1');
  await assert.rejects(mail.attachment({ messageId: 'm1', part: '9' }), /no attachment/);
});

test('search returns thread ids and the labels that matter', async () => {
  const r = await mail.search({ query: 'from:sarah', max: 5 });
  assert.deepEqual(r, [{ threadId: 't1', date: 'Mon', from: 'Sarah <sarah@stw.de>', to: 'me@x', subject: 'Pilot', snippet: 'snip', labels: ['INBOX'] }]);
});

test('one original mail has its thread identity, text and attachment metadata', async () => {
  const m = await mail.readMessage('m1');
  assert.equal(m.conversationId, 't1');
  assert.equal(m.messageId, 'm1');
  assert.equal(m.text, 'Hallo Florian');
  assert.deepEqual(m.attachments, [{ part: '1', name: 'Plan.pdf', type: 'application/pdf', size: 5 }]);
});
