import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore, syncOnce, acknowledge, view } from '../lib/sync.mjs';
import { buildIndex, whoIs } from '../lib/brain.mjs';

const h = (o) => Object.entries(o).map(([name, value]) => ({ name, value }));
const NOW = Date.UTC(2026, 11, 6, 12);

const mails = {
  a: { id: 'a', threadId: 'ta', labels: ['INBOX', 'UNREAD'], headers: h({ From: 'Sarah <sarah@studierendenwerke.de>' }), from: 'Sarah <sarah@studierendenwerke.de>', subject: 'Mensa Pilot', text: 'Können wir nächste Woche sprechen?', date: NOW - 1000, snippet: 'Können wir', files: [] },
  b: { id: 'b', threadId: 'tb', labels: ['INBOX', 'UNREAD'], headers: h({ From: 'Shop <news@shop.de>', 'List-Unsubscribe': '<x>', 'List-Id': 'l' }), from: 'Shop <news@shop.de>', subject: 'Sale', text: 'Alles reduziert', date: NOW - 2000, snippet: 'Alles', files: [] },
  c: { id: 'c', threadId: 'tc', labels: ['INBOX', 'UNREAD'], headers: h({ From: 'X <noreply@x.com>' }), from: 'X <noreply@x.com>', subject: 'Your login code: 991122', text: '', date: NOW - 3000, snippet: 'Your code 991122', files: [] },
};

function fakeGmail(ids) {
  return {
    unreadIds: async () => ({ ids: [...ids], complete: true }),
    getMessage: async (id) => mails[id],
    threadHasSent: async () => false,
    spamCount: async () => 3,
  };
}

test('brain index maps senders to their notes', () => {
  const idx = buildIndex({ projects: ['Mensa Pilot'], areas: ['KStW'], files: { 'Sarah Schmied (Deutsches Studierendenwerk)': 'mail: sarah@studierendenwerke.de', Friend: 'friend@gmail.com' } });
  assert.deepEqual(whoIs(idx, 'Sarah@studierendenwerke.de'), ['Sarah Schmied (Deutsches Studierendenwerk)']);
  assert.deepEqual(whoIs(idx, 'other@studierendenwerke.de'), ['Sarah Schmied (Deutsches Studierendenwerk)']);
  assert.deepEqual(whoIs(idx, 'stranger@gmail.com'), []);
});

test('sync sorts new mail, never stores a code, and notices mail read elsewhere', async () => {
  const store = openStore(mkdtempSync(path.join(os.tmpdir(), 'hermes-')));
  const brain = buildIndex({ projects: ['Mensa Pilot'], areas: [], files: { Sarah: 'sarah@studierendenwerke.de' } });
  const calls = [];
  const ai = async (input) => {
    calls.push(input);
    if (input.subject === 'Sale') return { category: 'newsletter', project: '', important: false, replyNeeded: false, summary: 'A sale', deadline: '' };
    return { category: 'project', project: 'Mensa Pilot', important: true, replyNeeded: true, summary: 'Wants a call next week', deadline: '' };
  };
  const r = await syncOnce(store, { gmail: fakeGmail(['a', 'b', 'c']), ai, brain, now: NOW });
  assert.equal(r.added, 3);
  const { a, b, c } = store.data.items;
  assert.equal(a.category, 'project');
  assert.equal(a.project, 'Mensa Pilot');
  assert.equal(a.replyNeeded, true);
  assert.deepEqual(a.knownAs, ['Sarah']);
  assert.equal(b.grey, true);
  assert.equal(c.category, 'code');
  assert.equal(c.summary, '');
  assert.ok(!JSON.stringify(store.data).includes('991122'), 'the code must not be stored');
  assert.equal(calls.length, 2, 'the AI never sees the login code');
  assert.equal(store.data.spam, 3);

  // Codes first, greyed last.
  assert.deepEqual(view(store).open.map((i) => i.id), ['c', 'a', 'b']);

  acknowledge(store, ['b'], NOW);
  await syncOnce(store, { gmail: fakeGmail(['c']), ai, brain, now: NOW + 1000 });
  assert.equal(store.data.items.a.state, 'read-elsewhere');
  assert.equal(store.data.items.b.state, 'acknowledged');
  assert.deepEqual(view(store).log.map((i) => i.id).sort(), ['a', 'b']);
  const { processed } = view(store);
  assert.deepEqual(processed.map(i => i.id).sort(), ['a', 'b', 'c']);
  assert.deepEqual(processed.map(i => i.date), processed.map(i => i.date).sort((a,b) => b-a));
  assert.ok(processed.some(i => i.grey));
  assert.ok(processed.some(i => i.state === 'acknowledged'));
  assert.ok(processed.some(i => i.state === 'read-elsewhere'));
});

test('works on rules alone without the AI', async () => {
  const store = openStore(mkdtempSync(path.join(os.tmpdir(), 'hermes-')));
  await syncOnce(store, { gmail: fakeGmail(['a', 'b']), ai: null, brain: buildIndex({}), now: NOW });
  assert.equal(store.data.items.a.category, 'personal');
  assert.equal(store.data.items.a.sortedBy, 'rules');
  assert.equal(store.data.items.b.category, 'newsletter');
});

test('a sent mail that asks for something becomes a Waiting For event, once', async () => {
  const store = openStore(mkdtempSync(path.join(os.tmpdir(), 'hermes-')));
  const sent = { id: 's1', threadId: 'ts', labels: ['SENT'], headers: [], from: 'Florian <f@x.de>', to: 'Olaf Kroll <olaf@stw-nrw.de>', subject: 'Verkostung', text: 'Hätten Sie Lust auf einen Kaffee in Köln?\n\nAm 01.12.2026 schrieb Olaf:\n> alt', date: NOW - 60_000, files: [] };
  const gmail = { ...fakeGmail([]), sentIds: async () => ['s1'], getMessage: async (id) => (id === 's1' ? sent : mails[id]), stripQuoted: (t) => t.split('\n\nAm ')[0] };
  const brain = buildIndex({ projects: ['NRW Taste Testing'], files: { 'Olaf Kroll (ARGE)': 'olaf@stw-nrw.de' }, waitingFor: '# Waiting on a person\n\n## KStW\n\n| Person | Waiting on | Chase by |\n|---|---|---|\n' });
  const seen = [];
  const asks = async (input) => { seen.push(input); return { asks: true, alreadyListed: 0, person: '[[Olaf Kroll (ARGE)]]', waitingOn: 'Reply to the 06-12-2026 mail: a coffee in Cologne', section: 'KStW' }; };
  await syncOnce(store, { gmail, ai: null, asks, brain, now: NOW });
  assert.equal(seen.length, 1);
  assert.doesNotMatch(seen[0].text, /alt/, 'the quoted part is not his');
  assert.deepEqual(seen[0].notesList, ['Olaf Kroll (ARGE)']);
  assert.equal(store.data.waiting.length, 1);
  assert.equal(store.data.waiting[0].section, 'KStW');
  await syncOnce(store, { gmail, ai: null, asks, brain, now: NOW + 1000 });
  assert.equal(seen.length, 1, 'a sent mail is looked at once');
});
