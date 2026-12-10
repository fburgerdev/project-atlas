import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateIdentity, identityToRecipient } from 'age-encryption';

const require = createRequire(import.meta.url);
const { PasswordStore, hostOf, baseDomain, parseCsv } = require('../src/main/passwords.js');
const { parseDiaExport, importDia } = require('../src/main/dia.js');
const S = require('../src/main/state.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'app-browser-test-'));

async function newStore(dir = tmp()) {
  const identity = await generateIdentity();
  const keyFile = path.join(dir, 'test.agekey');
  fs.writeFileSync(keyFile, `# test key\n${identity}\n`);
  const store = new PasswordStore({ file: path.join(dir, 'logins.age'), keyFile, recipient: await identityToRecipient(identity) });
  await store.load();
  return { store, dir, keyFile };
}

test('sites are matched by host, and by the site a login page belongs to', () => {
  assert.equal(hostOf('https://www.github.com/login'), 'github.com');
  assert.equal(hostOf('file:///c:/x'), '');
  assert.equal(baseDomain('accounts.google.com'), 'google.com');
  assert.equal(baseDomain('login.example.co.uk'), 'example.co.uk');
  assert.equal(baseDomain('192.168.1.1'), '192.168.1.1');
});

test('the CSV reader handles quotes, commas and line breaks inside fields', () => {
  const rows = parseCsv('\uFEFFname,url,username,password,note\r\n"A, B",https://a.org/,me,"p""w,x",\nb,https://b.org/,you,"two\nlines",n\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, 'A, B');
  assert.equal(rows[0].password, 'p"w,x');
  assert.equal(rows[1].password, 'two\nlines');
});

test('logins are saved encrypted and read back with the key', async () => {
  const { store, dir, keyFile } = await newStore();
  assert.equal(store.status().state, 'ready');
  assert.equal(store.add({ url: 'https://github.com/login', username: 'flo', password: 's3cret-value' }), 'added');
  assert.equal(store.add({ url: 'https://github.com/session', username: 'flo', password: 's3cret-value' }), 'same');
  await store.save();
  const raw = fs.readFileSync(path.join(dir, 'logins.age'));
  assert.ok(!raw.toString('latin1').includes('s3cret-value'), 'the file holds no password in clear');
  assert.ok(!raw.toString('latin1').includes('flo'), 'nor a username');

  const again = new PasswordStore({ file: path.join(dir, 'logins.age'), keyFile, recipient: store.recipient });
  await again.load();
  assert.equal(again.status().count, 1);
  assert.equal(again.forUrl('https://github.com/')[0].password, 's3cret-value');
});

test('without the key the store stays locked and refuses to write', async () => {
  const { store, dir } = await newStore();
  store.add({ url: 'https://a.org/', username: 'u', password: 'p' });
  await store.save();
  const locked = new PasswordStore({ file: path.join(dir, 'logins.age'), keyFile: path.join(dir, 'missing.agekey') });
  await locked.load();
  assert.equal(locked.status().state, 'locked');
  assert.deepEqual(locked.forUrl('https://a.org/'), []);
  await assert.rejects(locked.save());
});

test('a page gets its own site\'s logins only, the same host first', async () => {
  const { store } = await newStore();
  store.add({ url: 'https://accounts.google.com/', username: 'a', password: '1' });
  store.add({ url: 'https://mail.google.com/', username: 'b', password: '2' });
  store.add({ url: 'https://evil.com/', username: 'c', password: '3' });
  assert.deepEqual(store.forUrl('https://mail.google.com/u/0').map((l) => l.username), ['b', 'a']);
  assert.deepEqual(store.forUrl('https://google.com.evil.net/').map((l) => l.username), []);
  assert.equal(store.check('https://mail.google.com/', 'b', '2'), 'same');
  assert.equal(store.check('https://mail.google.com/', 'b', 'new'), 'update');
  assert.equal(store.check('https://mail.google.com/', 'z', 'x'), 'new');
  assert.ok(store.list().every((l) => !('password' in l)), 'the list never carries passwords');
});

test('a browser\'s password export is imported once, without doubles', async () => {
  const { store } = await newStore();
  const csv = 'name,url,username,password,note\nGitHub,https://github.com/login,flo,pw1,\nNo pw,https://x.org/,flo,,\n';
  assert.deepEqual(store.importCsv(csv), { added: 1, updated: 0, same: 0, skipped: 1 });
  assert.deepEqual(store.importCsv(csv), { added: 0, updated: 0, same: 1, skipped: 1 });
});

const DIA = `# Home

## Favorites
- https://mail.google.com/mail/u/0/
- https://calendar.google.com

## Tabs

### Uni
- https://klips2.uni-koeln.de
- https://www.ilias.uni-koeln.de

# YouTube

# EA

## Favorites
- https://mail.google.com/mail/u/0/#inbox

## Tabs
- https://enactus-koeln.de/
`;

test('a Dia export becomes spaces with pinned tabs and tabs, folders flattened', () => {
  const spaces = parseDiaExport(DIA);
  assert.deepEqual(spaces.map((s) => s.name), ['Home', 'YouTube', 'EA']);
  assert.deepEqual(spaces[0].pinned, ['https://mail.google.com/mail/u/0/', 'https://calendar.google.com']);
  assert.deepEqual(spaces[0].tabs, ['https://klips2.uni-koeln.de', 'https://www.ilias.uni-koeln.de']);
});

test('importing Dia fills the existing Home space, keeps the order and skips doubles', () => {
  const state = S.createState();
  const home = S.activeSpace(state);
  S.openTab(state, 'https://calendar.google.com');
  const first = importDia(state, DIA);
  assert.deepEqual(first, { spaces: 0, pinned: 2, tabs: 3, skipped: 1 });
  assert.equal(state.spaces.length, 2);
  assert.equal(state.activeSpaceId, home.id);
  assert.deepEqual(home.pinned.map((id) => state.tabs[id].url), ['https://mail.google.com/mail/u/0/', 'https://mail.google.com/mail/u/0/#inbox']);
  assert.deepEqual(home.tabs.map((id) => state.tabs[id].url), ['https://enactus-koeln.de/', 'https://klips2.uni-koeln.de', 'https://www.ilias.uni-koeln.de', 'https://calendar.google.com']);
  const again = importDia(state, DIA);
  assert.equal(again.spaces + again.pinned + again.tabs, 0);
});
