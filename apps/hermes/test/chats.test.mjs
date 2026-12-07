import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore, sortChats, handoffList, view, waitingOpen, waitingDone } from '../lib/sync.mjs';
import { openChats, addMessage, since, conversationText } from '../lib/chats.mjs';
import { toMessage } from '../lib/whatsapp.mjs';
import { buildIndex, parseWaitingFor, waitingSections, whoIsNamed, fieldLines } from '../lib/brain.mjs';

const NOW = Date.UTC(2026, 11, 7, 12);
const dirs = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'hermes-wa-')); return { store: openStore(d), chats: openChats(d) }; };
const msg = (o) => ({ id: o.id, chat: o.chat || 'jivan@s.whatsapp.net', chatName: o.chatName || '', group: Boolean(o.group), from: o.from || 'Jivan', fromMe: Boolean(o.fromMe), date: o.date, text: o.text, mentionsMe: Boolean(o.mentionsMe) });

const WAITING = `# Waiting For

# Waiting on a person

## Sector and partnerships

| Person | Waiting on | Chase by |
|---|---|---|
| [[Jivan (Vegan Meetups Köln)]] | Reply to Florian's 01-12-2026 message: whether he joins the Veganuary group | 11-12-2026\\* |

## Personal

| Person | Waiting on | Chase by |
|---|---|---|

# Waiting on a trigger

| Item | Trigger |
|---|---|
| Ask Max | the election is over |
`;

test('Waiting For rows and sections are read from the person part only', () => {
  const rows = parseWaitingFor(WAITING);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].section, 'Sector and partnerships');
  assert.equal(rows[0].person, '[[Jivan (Vegan Meetups Köln)]]');
  assert.ok(rows[0].line.startsWith('| [[Jivan'));
  assert.deepEqual(waitingSections(WAITING), ['Sector and partnerships', 'Personal']);
});

test('a WhatsApp name finds its person file, field lines summarise a note', () => {
  const idx = buildIndex({ files: { 'Jivan (Vegan Meetups Köln)': 'Last contacted: 01-12-2026\nStatus: waiting: reply\n\n- runs meetups', 'Jan Matthes (Uniklinik Köln)': '', 'Jan Wiese (X)': '' } });
  assert.deepEqual(whoIsNamed(idx, 'Jivan'), ['Jivan (Vegan Meetups Köln)']);
  assert.deepEqual(whoIsNamed(idx, 'Jan'), [], 'two Jans: none');
  assert.equal(fieldLines(idx.files['Jivan (Vegan Meetups Köln)']), 'Last contacted: 01-12-2026 · Status: waiting: reply');
});

test('the whole text of a WhatsApp message is kept, own messages and mentions too', () => {
  const long = 'x'.repeat(1200);
  const rec = toMessage({ key: { id: 'm1', remoteJid: '123@g.us', participant: '49170@s.whatsapp.net' }, pushName: 'Rike', messageTimestamp: NOW / 1000, message: { extendedTextMessage: { text: long, contextInfo: { mentionedJid: ['49111@s.whatsapp.net'] } } } }, { groupName: 'Juso HSG', me: '49111:7@s.whatsapp.net' });
  assert.equal(rec.text.length, 1200);
  assert.equal(rec.mentionsMe, true);
  assert.equal(rec.chatName, 'Juso HSG');
  const mine = toMessage({ key: { id: 'm2', remoteJid: '49170@s.whatsapp.net', fromMe: true }, messageTimestamp: NOW / 1000, message: { conversation: 'Kommst du?' } });
  assert.equal(mine.fromMe, true);
  assert.equal(mine.from, 'Florian');
  assert.equal(toMessage({ key: { id: 'm3', remoteJid: 'status@broadcast' }, message: { conversation: 'x' } }), null);
});

test('a burst becomes one item, sorted with the chat, and answers a Waiting For row', async () => {
  const { store, chats } = dirs();
  const brain = buildIndex({ projects: ['Veganuary 2027'], files: { 'Jivan (Vegan Meetups Köln)': 'Status: waiting: reply' }, waitingFor: WAITING });
  addMessage(store, chats, msg({ id: 'o1', fromMe: true, date: NOW - 864e5, text: 'Willst du in die Veganuary-Gruppe?' }), NOW - 864e5);
  chats.data.pendingAsks = [];
  assert.equal(addMessage(store, chats, msg({ id: 'a', date: NOW - 120_000, text: 'Hey! Ja, ich bin dabei.' }), NOW), 'new');
  assert.equal(addMessage(store, chats, msg({ id: 'b', date: NOW - 60_000, text: 'Wann ist das erste Meetup?' }), NOW), 'joined');
  assert.equal(addMessage(store, chats, msg({ id: 'b', date: NOW - 60_000, text: 'dup' }), NOW), 'dup');
  const items = Object.values(store.data.items);
  assert.equal(items.length, 1);
  const calls = [];
  const ai = async (input) => { calls.push(input); return { category: 'project', project: 'Veganuary 2027', important: true, replyNeeded: true, reason: 'Jivan says yes and asks a date', summary: 'Joins, asks for the first meetup', deadline: '', answers: [1] }; };
  assert.equal(await sortChats(store, chats, { ai, asks: null, brain, now: NOW }), 1);
  assert.equal(calls.length, 1, 'one call for the burst');
  assert.match(calls[0].text, /Florian: Willst du/);
  assert.match(calls[0].text, /Jivan \(new\): Wann ist/);
  assert.equal(calls[0].wroteBefore, true);
  assert.deepEqual(calls[0].notes, ['Jivan (Vegan Meetups Köln): Status: waiting: reply']);
  const item = items[0];
  assert.equal(item.project, 'Veganuary 2027');
  assert.equal(item.grey, false);
  assert.equal(item.reason, 'Jivan says yes and asks a date');
  const open = waitingOpen(store);
  assert.equal(open.length, 1);
  assert.equal(open[0].kind, 'answered');
  assert.ok(open[0].line.includes('Jivan'));
  // Handed to Hestia with the chat as text.
  const h = handoffList(store, chats);
  assert.equal(h[0].source, 'whatsapp');
  assert.match(h[0].text, /Wann ist das erste Meetup/);
  // Sorted once only; answered once only.
  assert.equal(await sortChats(store, chats, { ai, asks: null, brain, now: NOW + 60_000 }), 0);
  assert.equal(waitingDone(store, open[0].id, 'removed'), true);
  assert.equal(waitingOpen(store).length, 0);
  assert.equal(view(store).waiting[0].result, 'removed');
});

test('he answers on the phone: the item is done and not handed over', () => {
  const { store, chats } = dirs();
  addMessage(store, chats, msg({ id: 'a', date: NOW - 60_000, text: 'Kommst du morgen?' }), NOW);
  const item = Object.values(store.data.items)[0];
  item.replyNeeded = true;
  addMessage(store, chats, msg({ id: 'r', fromMe: true, date: NOW, text: 'Ja!' }), NOW);
  assert.equal(item.state, 'answered');
  assert.equal(handoffList(store, chats).length, 0);
});

test('a group stays greyed unless it matters; his own messages become a Waiting For row', async () => {
  const { store, chats } = dirs();
  const brain = buildIndex({ projects: ['StuPa Motion UzK'], waitingFor: WAITING });
  addMessage(store, chats, msg({ id: 'g1', chat: '1@g.us', chatName: 'Juso HSG', group: true, from: 'Rike', date: NOW - 600_000, text: 'Pizza heute?' }), NOW);
  addMessage(store, chats, msg({ id: 'f1', chat: 'rike@s.whatsapp.net', fromMe: true, date: NOW - 600_000, text: 'Kannst du Hannah fragen, ob sie mitplant?' }), NOW);
  const ai = async () => ({ category: 'other', project: '', important: false, replyNeeded: false, reason: 'chatter', summary: 'Pizza', deadline: '', answers: [] });
  const asksCalls = [];
  const asks = async (input) => { asksCalls.push(input); return { asks: true, alreadyListed: 0, person: 'Rike (Juso HSG)', waitingOn: 'Reply to the 07-12-2026 message: whether Hannah joins planning. See [[StuPa Motion UzK]]', section: 'Sector and partnerships' }; };
  await sortChats(store, chats, { ai, asks, brain, now: NOW });
  const g = store.data.items['wa:g1'];
  assert.equal(g.grey, true);
  assert.equal(asksCalls.length, 1);
  assert.match(asksCalls[0].text, /What Florian sent now:\nKannst du Hannah/);
  const ev = waitingOpen(store).find((e) => e.kind === 'asked');
  assert.equal(ev.chaseBy, '17-12-2026\\*');
  assert.equal(chats.data.pendingAsks.length, 0);
  // The brain update gets the one-to-one chat, not the group's chatter.
  const out = since(store, chats, NOW - 864e5);
  assert.deepEqual(out.map((c) => c.chat), ['rike@s.whatsapp.net']);
  assert.equal(out[0].messages[0].sent, true);
  assert.match(conversationText(chats, '1@g.us'), /Rike: Pizza heute/);
});
