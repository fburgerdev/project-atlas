import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractCode, rulesFor, parseFrom, isGrey } from '../lib/classify.mjs';

const h = (o) => Object.entries(o).map(([name, value]) => ({ name, value }));

test('finds login codes in subject and text', () => {
  assert.equal(extractCode('Your verification code is 482913', ''), '482913');
  assert.equal(extractCode('Ihr Bestätigungscode', 'Hallo,\nIhr Code lautet:\n\n735 201\n\nGültig für 10 Minuten.'), '735 201');
  assert.equal(extractCode('Sign in to Example', 'Use this code to sign in:\nK7P2QX\nIf this was not you, ignore it.'), 'K7P2QX');
});

test('does not mistake dates, prices and normal mail for codes', () => {
  assert.equal(extractCode('Treffen am Dienstag', 'Hi Florian,\nwie wäre 14:30 am 12.12.?\nLG'), null);
  assert.equal(extractCode('Your order', 'Order 2026 total 49,99 €'), null);
  assert.equal(extractCode('Rechnung 2026-1234', 'Ihre Rechnung über 120 €'), null);
});

test('rules sort the obvious kinds', () => {
  assert.equal(rulesFor({ headers: h({ From: 'Code <noreply@x.com>' }), subject: 'Your login code: 123456', text: '' }).category, 'code');
  assert.equal(rulesFor({ headers: h({ From: 'News <newsletter@shop.de>', 'List-Unsubscribe': '<x>', 'List-Id': 'l' }), subject: 'Angebote', text: '' }).category, 'newsletter');
  assert.equal(rulesFor({ headers: h({ From: 'DHL <noreply@dhl.de>' }), subject: 'Ihre Sendung kommt', text: '' }).category, 'shipping');
  assert.equal(rulesFor({ headers: h({ From: 'Shop <billing@shop.de>' }), subject: 'Ihre Rechnung', text: '' }).category, 'invoice');
  assert.equal(rulesFor({ headers: h({ From: 'Anna <anna@gmail.com>' }), subject: 'Einladung: Treffen', text: '', hasCalendar: true }).category, 'invite');
  const reply = rulesFor({ headers: h({ From: 'Jörg <joerg@kstw.de>' }), subject: 'Re: Mensa', text: 'Danke', threadHasSent: true });
  assert.equal(reply.category, 'reply');
  assert.equal(reply.person, true);
  assert.equal(rulesFor({ headers: h({ From: 'Anna <anna@gmail.com>' }), subject: 'Hallo', text: 'Lust auf Kaffee?' }).category, 'personal');
});

test('a meeting invitation with a passcode is not a login code', () => {
  const text = ['Microsoft Teams-Besprechung', 'Teilnehmen: https://teams.microsoft.com/meet/395997235909567?p=Xb7', 'Besprechungs-ID: 395 997 235 909 567', 'Passcode: sn3tV9a9'].join('\r\n');
  assert.equal(extractCode('Austausch PBU', 'Besprechungs-ID: 395 997 235 909 567'), null);
  assert.notEqual(rulesFor({ headers: h({ From: 'Magdalena <m@kstw.de>' }), subject: 'Austausch PBU', text }).category, 'code');
  assert.notEqual(rulesFor({ headers: h({ From: 'X <noreply@x.com>' }), subject: 'Your login code: 123456', text: '', knownSender: true }).category, 'code');
});

test('parses senders and greys the unimportant', () => {
  assert.deepEqual(parseFrom('"Max Muster" <Max@Example.org>'), { name: 'Max Muster', email: 'max@example.org' });
  assert.deepEqual(parseFrom('max@example.org'), { name: 'max@example.org', email: 'max@example.org' });
  assert.equal(isGrey({ category: 'newsletter' }), true);
  assert.equal(isGrey({ category: 'newsletter', important: true }), false);
  assert.equal(isGrey({ category: 'project' }), false);
});
