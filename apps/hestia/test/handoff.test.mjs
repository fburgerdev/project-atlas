// Mail Hermes marked "reply needed" becomes a reply thread here, once per mail thread.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanup } from './helpers.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'app-ai-handoff-'));
process.env.APP_AI_DATA = path.join(root, 'data');
process.env.APP_AI_FAKE = '1';
fs.mkdirSync(process.env.APP_AI_DATA, { recursive: true });

const { loadConfig } = await import('../server/config.js');
const config = loadConfig();
const store = await import('../server/store.js');
const { getState } = await import('../server/state.js');
const handoff = await import('../server/handoff.js');
const runner = await import('../server/runner.js');
runner.initRunner(config);
// Exercise the real durable thread queue without launching background agents.
(await import('../server/gate.js')).lockFor('update');

test.after(() => { handoff.stop(); cleanup(root); });

test('feed reader saves the returned time, drains overflow, cancels stale replies and retries a failed detail read', async () => {
  const { openStore } = await import('../../hermes/lib/sync.mjs');
  const { readEvidence } = await import('../../hermes/lib/evidence.mjs');
  const { initHermes } = await import('../server/hermes.js');
  const publisher = openStore(path.join(root, 'hermes'));
  const now = Date.now();
  for (let i = 0; i < 10; i++) publisher.data.items['msg' + i] = {
    id: 'msg' + i, threadId: 'one-conversation', source: 'mail', date: now + i, replyNeeded: true, replyContext: 'professional', state: 'new',
  };
  publisher.save();
  const times = [];
  let detailAvailable = false;
  initHermes({}, { fetch: async url => {
    const request = new URL(url);
    if (request.pathname === '/api/mail/handoff') return Response.json(Object.values(publisher.data.items));
    if (request.pathname === '/api/mail/evidence') return Response.json(await readEvidence(request.searchParams, {
      outlook: async () => ({ mailbox: 'account-scoped-mailbox', conversationId: 'outlook-c-inbox', messageId: 'outlook', text: 'Original Outlook question' }),
    }));
    if (request.pathname.startsWith('/api/text/')) return detailAvailable
      ? Response.json({ text: 'chat context', replyContext: 'professional', replyNeeded: true, conversationId: 'test-chat', messageIds: ['new'] }) : Response.json({}, { status: 503 });
    assert.equal(request.pathname, '/api/mail/changes');
    const time = Number(request.searchParams.get('since'));
    times.push(time);
    return Response.json(publisher.changesSince(time));
  } });
  const firstTime = publisher.changesSince(0).fetchedAt;
  assert.equal((await handoff.pollFeed()).length, 8);
  delete publisher.data.items.msg8;
  publisher.data.items.outlook = {
    id: 'outlook', threadId: 'outlook-c-inbox', provider: 'outlook', source: 'outlook',
    account: 'account', mailbox: 'me', mailboxKey: 'account-scoped-mailbox', replyNeeded: true, replyContext: 'professional', state: 'new', date: now,
  };
  publisher.save();
  const mixed = (await handoff.pollFeed()).map(id => store.getThread(id));
  assert.equal(mixed.length, 2);
  const outlook = mixed.find(t => t.outlookItem === 'outlook');
  assert.equal(outlook.mailThreadId, undefined);
  assert.equal(outlook.mailSource.mailbox, 'account-scoped-mailbox');
  assert.match(store.readMessages(outlook.id)[0].text, /Original Outlook question/);
  assert.ok(mixed.some(t => t.mailThreadId === 'one-conversation'));
  assert.deepEqual(times, [0, firstTime]);
  publisher.data.items.msg0.state = 'read-elsewhere';
  publisher.data.items['wa:new'] = { id: 'wa:new', chat: 'test-chat', source: 'whatsapp', replyContext: 'professional', date: now, replyNeeded: true, state: 'new' };
  publisher.save();
  await assert.rejects(handoff.pollFeed(), /503/);
  const saved = publisher.changesSince(0).fetchedAt;
  detailAvailable = true;
  const [thread] = await handoff.pollFeed();
  assert.equal(times.at(-1), saved);
  assert.equal(store.getThread(thread).waItem, 'wa:new');
  assert.match(store.readMessages(thread)[0].text, /chat context/);
  assert.deepEqual(await handoff.pollFeed(), []);
});

const NOW = Date.UTC(2026, 11, 7, 12);

test('Outlook uses exact mailbox evidence on bootstrap and retry, even when Gmail has the same conversation', async () => {
  fs.rmSync(path.join(process.env.APP_AI_DATA, 'hermes-inbox.json'), { force: true });
  const { initHermes } = await import('../server/hermes.js');
  const now = Date.now();
  const boxes = ['primary@example.test', 'shared@example.test'];
  const items = boxes.map(mailbox => ({
    id: 'outlook:user:' + mailbox + ':id/+', provider: 'outlook', source: 'outlook', account: 'user',
    mailbox: 'b:user:' + mailbox, mailboxName: mailbox, conversationId: 'one-conversation', messageIds: ['id/+'], date: now, replyNeeded: true, replyContext: 'professional', subject: 'Meeting',
  }));
  let first = true;
  let mismatch = true;
  const reads = [];
  initHermes({}, { fetch: async url => {
    const request = new URL(url);
    assert.equal(request.pathname, '/api/mail/evidence');
    const identity = Object.fromEntries(request.searchParams);
    reads.push(identity);
    return Response.json({ ...identity, mailbox: mismatch && identity.mailbox === items[0].mailbox ? items[1].mailbox : identity.mailbox, text: 'Original for ' + identity.mailbox });
  } });
  const options = { now, legacy: async () => [], fetchChanges: async () => {
    const changes = first ? items.map(item => ({ type: 'added', item })) : [];
    first = false;
    return { fetchedAt: now, changes };
  } };
  await assert.rejects(handoff.pollFeed(options), /mismatched Outlook/);
  mismatch = false;
  const [id] = await handoff.pollFeed(options);
  const thread = store.getThread(id);
  assert.equal(thread.mailThreadId, undefined);
  assert.equal(thread.outlookItem, items[0].id);
  assert.deepEqual(reads.map(r => r.mailbox), [items[0].mailbox, items[1].mailbox, items[0].mailbox]);
  assert.deepEqual(reads[0], { provider: 'outlook', conversationId: 'one-conversation', messageId: 'id/+', mailbox: items[0].mailbox });
  store.loadThreads();
  assert.deepEqual(store.getThread(id).mailSource, { source: 'outlook', provider: 'outlook', account: 'user', mailbox: items[0].mailbox, mailboxName: boxes[0], conversationId: 'one-conversation', messageIds: ['id/+'] });
  const prompt = store.readMessages(id)[0].text;
  assert.match(prompt, /Original for b:user:primary@example.test/);
  assert.match(prompt, /Outlook reply.txt/);
  assert.deepEqual(await handoff.pollFeed(options), []);
  assert.equal(store.listThreads().filter(t => items.some(item => item.id === t.outlookItem)).length, 2);
});
test('managed replies resume the account cursor and keep identical Gmail IDs on different accounts separate', async () => {
  const now = Date.now();
  const times = [];
  fs.writeFileSync(path.join(process.env.APP_AI_DATA, 'hermes-inbox.json'), JSON.stringify({ since: 4321, pending: {}, handled: {} }));
  const poll = account => handoff.pollFeed({ scope: { account }, now,
    legacy: async () => [{ id: 'm' }, { id: 'foreign' }],
    fetchChanges: async (since, scope) => {
      times.push([scope.account, since]);
      const item = { id: 'm', messageIds: ['m'], conversationId: 'overlap', account,
        source: 'mail', replyNeeded: true, replyContext: 'professional', date: now };
      return { fetchedAt: now, changes: since === now ? [] : [
        { type: 'added', item }, { type: 'added', item: { ...item, id: 'foreign', account: 'different' } },
      ] };
    },
  });
  const [a] = await poll('account-a');
  const [b] = await poll('account-b');
  store.loadThreads();
  assert.deepEqual(await poll('account-a'), []);
  assert.deepEqual(times, [['account-a', 4321], ['account-b', 0], ['account-a', now]]);
  assert.equal(store.getThread(a).gmailAccount, 'account-a');
  assert.equal(store.getThread(b).gmailAccount, 'account-b');
  assert.notEqual(store.getThread(a).feedKey, store.getThread(b).feedKey);
  assert.equal(store.listThreads().filter(t => t.mailThreadId === 'overlap').length, 2);
});

const item = (id, threadId, date, more = {}) => ({ id, threadId, date, replyContext: 'professional', subject: `Mail ${id}`, fromName: 'Sarah', fromEmail: 'sarah@stw.de', summary: 'asks for a date', ...more });

test('each new mail gets one reply thread, Hermes is told, and old mail is left alone', async () => {
  const taken = [];
  const list = async () => [
    item('old', 'tOld', NOW - 3 * 864e5),
    item('unknown', 'tUnknown', NOW, { replyContext: undefined }),
    item('a', 'tA', NOW - 3600_000, { deadline: '09-12-2026', project: 'Mensa Pilot' }),
  ];
  const opened = await handoff.pollOnce({ now: NOW, list, taken: async (id, thread) => { taken.push([id, thread]); } });
  assert.equal(opened.length, 1);
  const t = store.getThread(opened[0]);
  assert.equal(t.kind, 'mail-reply');
  assert.equal(t.mailThreadId, 'tA');
  assert.equal(t.title, 'Reply: Mail a');
  const first = store.readMessages(t.id)[0].text;
  assert.match(first, /Hermes noticed it/);
  assert.match(first, /Gmail thread id: tA/);
  assert.match(first, /From: Sarah <sarah@stw\.de>/);
  assert.match(first, /asks for a date; deadline 09-12-2026; project Mensa Pilot/);
  assert.deepEqual(taken, [['a', t.id]]);
  assert.equal(getState().handoffSince, NOW - 24 * 3600_000);

  // Hermes did not hear back the first time: the next round opens nothing new, only tells it again.
  const again = await handoff.pollOnce({ now: NOW + 1000, list, taken: async (id, thread) => { taken.push([id, thread]); } });
  assert.deepEqual(again, []);
  assert.deepEqual(taken.at(-1), ['a', '']);
});

test('a mail thread the brain update already opened a reply for is not opened twice', async () => {
  const old = store.createThread({ title: 'Reply: earlier', kind: 'mail-reply' });
  store.appendMessage(old.id, { role: 'user', auto: true, text: 'A mail arrived …\n\nGmail thread id: tB\nSubject: x' });
  const opened = await handoff.pollOnce({ now: NOW + 2000, list: async () => [item('b', 'tB', NOW)], taken: async () => {} });
  assert.deepEqual(opened, []);
});

test('a WhatsApp chat that needs an answer gets one thread with the chat in it', async () => {
  const taken = [];
  const wa = { id: 'wa:m1', source: 'whatsapp', replyContext: 'professional', state: 'new', chat: 'jivan@s.whatsapp.net', group: false, fromName: 'Jivan', subject: 'WhatsApp', date: NOW + 5000, summary: 'asks when the first meetup is', project: 'Veganuary 2027', text: '07.12. 12:00 Jivan (new): Wann ist das erste Meetup?' };
  const opened = await handoff.pollOnce({ now: NOW + 6000, list: async () => [wa], taken: async (id, thread) => { taken.push([id, thread]); } });
  assert.equal(opened.length, 1);
  const t = store.getThread(opened[0]);
  assert.equal(t.kind, 'mail-reply');
  assert.equal(t.waItem, 'wa:m1');
  assert.equal(t.mailThreadId, undefined);
  const first = store.readMessages(t.id)[0].text;
  assert.match(first, /WhatsApp message in Jivan/);
  assert.match(first, /Wann ist das erste Meetup\?/);
  assert.match(first, /project Veganuary 2027/);
  assert.deepEqual(taken, [['wa:m1', t.id]]);
  const again = await handoff.pollOnce({ now: NOW + 7000, list: async () => [wa], taken: async () => {} });
  assert.deepEqual(again, [], 'one thread per item');
});

test('reading replies leaves quiet messages available to an independent reader after restart', async () => {
  const { openStore, acknowledge } = await import('../../hermes/lib/sync.mjs');
  const dir = path.join(root, 'mixed-inbox');
  const publisher = openStore(dir);
  const scope = { account: 'work-inbox' };
  const mail = { provider: 'gmail', account: scope.account, date: NOW, state: 'new' };
  publisher.data.items = {
    statement: { ...mail, id: 'statement', threadId: 'statements', replyNeeded: false },
    request: { ...mail, id: 'request', threadId: 'review', replyNeeded: true, replyContext: 'professional' },
  };
  publisher.save();
  const poll = () => handoff.pollFeed({
    scope, now: NOW, legacy: async () => [publisher.data.items.request],
    fetchChanges: async since => publisher.changesSince(since),
  });
  const opened = await poll();
  assert.deepEqual(opened.map(id => store.getThread(id).mailThreadId), ['review']);
  acknowledge(publisher, ['statement']);
  assert.deepEqual(await poll(), []);

  const history = openStore(dir).changesSince(0).changes;
  assert.deepEqual(history.map(({ type, item }) => [type, item.messageIds]), [
    ['added', ['statement']], ['added', ['request']], ['updated', ['statement']],
  ]);
  assert.equal(history.at(-1).item.state, 'acknowledged');
});
