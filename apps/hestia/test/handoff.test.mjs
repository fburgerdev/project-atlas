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

test.after(() => { handoff.stop(); cleanup(root); });

const NOW = Date.UTC(2026, 11, 7, 12);
const item = (id, threadId, date, more = {}) => ({ id, threadId, date, subject: `Mail ${id}`, fromName: 'Sarah', fromEmail: 'sarah@stw.de', summary: 'asks for a date', ...more });

test('each new mail gets one reply thread, Hermes is told, and old mail is left alone', async () => {
  const taken = [];
  const list = async () => [
    item('old', 'tOld', NOW - 3 * 864e5),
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
  const wa = { id: 'wa:m1', source: 'whatsapp', chat: 'jivan@s.whatsapp.net', group: false, fromName: 'Jivan', subject: 'WhatsApp', date: NOW + 5000, summary: 'asks when the first meetup is', project: 'Veganuary 2027', text: '07.12. 12:00 Jivan (new): Wann ist das erste Meetup?' };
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
