import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
// The real Atlas side, so both ends are tested against each other.
import { createClientSync } from '../../atlas/clientsync.mjs';

const require = createRequire(import.meta.url);
const S = require('../src/main/state.js');
const { AtlasSync, deviceName } = require('../src/main/datasync.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'odysseus-sync-'));

// A state with two spaces, pinned and open tabs, a split, an archive and own settings.
function sample() {
  const state = S.createState();
  const home = S.activeSpace(state);
  const mail = S.openTab(state, 'https://mail.google.com', { title: 'Mail', now: 1 });
  S.pinTab(state, mail.id);
  S.updateTab(state, mail.id, { url: 'https://mail.google.com/inbox/123', favicon: 'https://mail.google.com/favicon.ico' });
  const a = S.openTab(state, 'https://a.org', { title: 'A', now: 2 });
  const b = S.openTab(state, 'https://b.org', { title: 'B', now: 3 });
  S.setSplit(state, a.id, b.id);
  S.closeTab(state, S.openTab(state, 'https://gone.org', { now: 4 }).id, 5);
  const work = S.getSpace(state, 'hestia');
  const docs = S.openTab(state, 'https://docs.org', { spaceId: work.id, title: 'Docs', now: 6 });
  S.pinTab(state, docs.id);
  S.openTab(state, 'https://ticket.org', { spaceId: work.id, now: 7 });
  state.settings.sidebarWidth = 300;
  state.settings.archiveAfterHours = 24;
  state.window = { bounds: { x: 1, y: 2, width: 800, height: 600 }, maximized: false };
  S.switchSpace(state, home.id);
  return { state, home, work, mail, a, b, docs };
}

test('the state splits into shared items and this device\'s session, and joins back as it was', () => {
  const { state, home, work, mail } = sample();
  const { items, session } = S.splitState(state);
  assert.deepEqual(Object.keys(items).sort(), [`space/${home.id}`, `space/${work.id}`, 'settings/main'].sort());
  // A space carries its name, colour, place and pinned tabs at their pinned address; never open tabs.
  assert.deepEqual(items[`space/${home.id}`], { name: 'Home', color: home.color, order: 0, pinned: [{ id: mail.id, url: 'https://mail.google.com', title: 'Mail' }] });
  assert.equal(items[`space/${work.id}`].order, 1);
  // Settings that belong to a machine stay on it.
  assert.equal(items['settings/main'].archiveAfterHours, 24);
  for (const k of S.DEVICE_SETTINGS) assert.equal(k in items['settings/main'], false, k);
  assert.equal(session.settings.sidebarWidth, 300);
  // Open tabs, the split, the archive and the window are the session's.
  assert.equal(session.spaces[home.id].tabs.length, 2);
  assert.ok(session.spaces[home.id].split);
  assert.equal(session.archive[0].url, 'https://gone.org');
  assert.equal(session.tabs[mail.id].url, 'https://mail.google.com/inbox/123');
  assert.equal(session.window.bounds.width, 800);

  assert.deepEqual(S.joinState(items, session), S.loadState(S.serialize(state)));
});

test('joining retains device tabs and migrates legacy shared pins into Home', () => {
  const { state, work } = sample();
  const { items, session } = S.splitState(state);
  delete items[`space/${work.id}`];
  items['space/sNew'] = { name: 'Reading', color: S.COLORS[2], order: 5, pinned: [{ id: 'tP', url: 'https://read.org', title: 'Read' }] };
  const joined = S.joinState(items, session, 99);
  assert.deepEqual(joined.spaces.map((s) => s.name), ['Home', 'Hestia']);
  assert.ok(joined.spaces[1].tabs.some(id => joined.tabs[id].url === 'https://ticket.org'));
  assert.ok(joined.spaces[0].pinned.includes('tP'));
  assert.equal(joined.tabs.tP.legacySpace.name, 'Reading');
  assert.equal(joined.tabs.tP.url, 'https://read.org');
  assert.equal(joined.tabs.tP.pinnedUrl, 'https://read.org');
});

// ---- two devices through Atlas ----

async function atlas() {
  const dir = tmp();
  const cs = createClientSync({ dir });
  const server = http.createServer((req, res) => cs.handle(req, res, new URL(req.url, 'http://x').pathname));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { dir, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

// What main.js does around the sync, on a plain object instead of the window.
function device(name, url, clock, { state = S.createState(), fresh = false, logins = null } = {}) {
  const d = { state, history: [{ url: `https://${name}.example/`, title: name, visits: 1 }], logins, dir: tmp() };
  const items = () => {
    const { items } = S.splitState(d.state);
    if (d.logins) items['logins/main'] = { age: d.logins };
    return items;
  };
  const files = () => ({ 'session.json': S.splitState(d.state).session, 'history.json': d.history });
  const apply = (taken) => {
    const { items: it, session } = S.splitState(d.state);
    let model = false;
    for (const [k, v] of Object.entries(taken)) {
      if (k === 'logins/main') { if (v) d.logins = v.age; continue; }
      model = true;
      if (v === null) delete it[k]; else it[k] = v;
    }
    if (model) d.state = S.joinState(it, session);
  };
  d.sync = new AtlasSync({ dir: d.dir, url: typeof url === 'function' ? url : () => url, items, files, apply, fresh, device: name, now: clock });
  d.change = (fn) => { fn(d.state); d.sync.notice(); };
  d.space = (n) => d.state.spaces.find((s) => s.name === n);
  return d;
}

function clock() {
  let t = 1_000_000;
  return () => (t += 1000);
}

test('the laptop pushes what it has; a new phone takes it instead of its defaults; device files stay apart', async () => {
  const at = await atlas();
  try {
    const now = clock();
    const laptop = device('laptop', at.url, now, { state: sample().state, logins: Buffer.from('age-encrypted bytes').toString('base64') });
    const st = await laptop.sync.sync();
    assert.equal(st.error, '');
    assert.equal(st.pending, 0);
    const itemsDir = path.join(at.dir, 'apps/odysseus/items');
    assert.deepEqual(fs.readdirSync(itemsDir).sort(), ['logins', 'settings', 'space']);
    assert.equal(fs.readdirSync(path.join(itemsDir, 'space')).length, 2);
    const onAtlas = JSON.parse(fs.readFileSync(path.join(itemsDir, 'logins/main.json'), 'utf8'));
    assert.equal(Buffer.from(onAtlas.data.age, 'base64').toString(), 'age-encrypted bytes');
    assert.deepEqual(fs.readdirSync(path.join(at.dir, 'devices/laptop/odysseus')).sort(), ['history.json', 'session.json']);

    const phone = device('phone', at.url, now, { fresh: true });
    await phone.sync.sync();
    assert.deepEqual(phone.state.spaces.map((s) => s.name), ['Home', 'Hestia']);
    assert.deepEqual(phone.state.spaces.map((s) => s.id), laptop.state.spaces.map((s) => s.id));
    assert.equal(phone.state.settings.archiveAfterHours, 24);
    assert.equal(phone.state.settings.sidebarWidth, 260); // the laptop's own width stays the laptop's
    assert.equal(phone.logins, laptop.logins);
    // Pinned tabs come along, open tabs do not.
    assert.equal(S.orderedTabs(phone.space('Home')).length, 1);
    assert.equal(fs.readdirSync(path.join(itemsDir, 'space')).length, 2, 'the phone\'s own Home was dropped, not pushed');
    const laptopHistory = JSON.parse(fs.readFileSync(path.join(at.dir, 'devices/laptop/odysseus/history.json'), 'utf8'));
    assert.equal(laptopHistory[0].title, 'laptop');
    assert.equal(JSON.parse(fs.readFileSync(path.join(at.dir, 'devices/phone/odysseus/history.json'), 'utf8'))[0].title, 'phone');

    // Nothing changed: a round sends nothing and takes nothing.
    const before = fs.statSync(path.join(itemsDir, 'settings/main.json')).mtimeMs;
    await laptop.sync.sync();
    await phone.sync.sync();
    assert.equal(fs.statSync(path.join(itemsDir, 'settings/main.json')).mtimeMs, before);
    assert.equal(laptop.sync.status.pending + phone.sync.status.pending, 0);
  } finally { await at.close(); }
});

test('the newer change wins, whichever device syncs first', async () => {
  const at = await atlas();
  try {
    const now = clock();
    const laptop = device('laptop', at.url, now, { state: sample().state });
    await laptop.sync.sync();
    const phone = device('phone', at.url, now, { fresh: true });
    await phone.sync.sync();

    // Laptop first, then the phone's later rename.
    laptop.change((s) => S.setSpaceColor(s, 'hestia', S.COLORS[1]));
    phone.change((s) => S.setSpaceColor(s, 'hestia', S.COLORS[2]));
    await laptop.sync.sync();
    await phone.sync.sync();
    await laptop.sync.sync();
    assert.equal(laptop.state.spaces[1].color, S.COLORS[2]);
    assert.equal(phone.state.spaces[1].color, S.COLORS[2]);

    // The newer change syncs first: the older one is answered with the winner.
    laptop.change((s) => S.setSpaceColor(s, s.spaces[0].id, S.COLORS[3]));
    phone.change((s) => S.setSpaceColor(s, s.spaces[0].id, S.COLORS[4]));
    await phone.sync.sync();
    await laptop.sync.sync();
    assert.equal(laptop.state.spaces[0].color, S.COLORS[4]);
    assert.equal(phone.state.spaces[0].color, S.COLORS[4]);
    assert.equal(laptop.sync.status.pending, 0);

    // Different items changed on each side both stay.
    laptop.change((s) => { s.settings.archiveAfterHours = 6; });
    phone.change((s) => S.setSpaceColor(s, 'home', S.COLORS[5]));
    await laptop.sync.sync();
    await phone.sync.sync();
    await laptop.sync.sync();
    for (const d of [laptop, phone]) {
      assert.equal(d.state.settings.archiveAfterHours, 6);
      assert.equal(d.state.spaces[0].color, S.COLORS[5]);
    }
  } finally { await at.close(); }
});

test('handoff of a pin syncs its ownership and retains the receiving device session', async () => {
  const at = await atlas();
  try {
    const now = clock();
    const { state, mail } = sample();
    const laptop = device('laptop', at.url, now, { state });
    await laptop.sync.sync();
    const phone = device('phone', at.url, now, { fresh: true });
    await phone.sync.sync();
    S.updateTab(phone.state, mail.id, { url: 'https://mail.google.com/mobile' });
    laptop.change(s => S.handoffTab(s, mail.id));
    await laptop.sync.sync();
    await phone.sync.sync();
    assert.equal(S.spaceOfTab(phone.state, mail.id).id, 'hestia');
    assert.equal(phone.state.tabs[mail.id].url, 'https://mail.google.com/mobile');
  } finally { await at.close(); }
});

test('offline: changes are kept, the browser goes on, and they are sent once Atlas is back', async () => {
  const at = await atlas();
  try {
    const now = clock();
    let url = 'http://127.0.0.1:9'; // nothing listens there
    const laptop = device('laptop', () => url, now, { state: sample().state });
    const st = await laptop.sync.sync();
    assert.match(st.error, /not reachable/);
    assert.ok(st.pending > 0);
    laptop.change((s) => S.setSpaceColor(s, 'hestia', S.COLORS[4]));
    // sync.json keeps what waits, across a restart.
    const reread = new AtlasSync({ dir: laptop.dir, url: () => at.url, items: () => S.splitState(laptop.state).items, files: () => ({}), device: 'laptop', now });
    assert.ok(reread.pendingCount() > 0);
    url = at.url;
    const back = await reread.sync();
    assert.equal(back.error, '');
    assert.equal(back.pending, 0);
    const names = fs.readdirSync(path.join(at.dir, 'apps/odysseus/items/space'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(at.dir, 'apps/odysseus/items/space', f), 'utf8')).data.color).sort();
    assert.deepEqual(names, [S.COLORS[0], S.COLORS[4]].sort());
  } finally { await at.close(); }
});

test('upgrade reads newer legacy pins before retiring their shared item', async () => {
  const at = await atlas();
  try {
    const now = clock();
    const legacy = { name: 'Research', pinned: [{ id: 'old', url: 'https://old.org' }] };
    const source = new AtlasSync({ dir: tmp(), device: 'old-browser', url: at.url, now,
      items: () => ({ 'space/area-research': legacy }) });
    await source.sync();
    const local = device('upgrade', at.url, now, { state: S.joinState({ 'space/area-research': legacy }) });
    local.sync.db.known['space/area-research'] = { ...source.db.known['space/area-research'] };
    legacy.pinned.push({ id: 'new', url: 'https://new.org' });
    await source.sync();
    assert.equal((await local.sync.sync()).error, '');
    const fresh = device('fresh', at.url, now, { fresh: true });
    assert.equal((await fresh.sync.sync()).error, '');
    assert.deepEqual(fresh.state.spaces[0].pinned, ['old', 'new']);
    assert.deepEqual(fresh.state.tabs.new.legacySpace, { id: 'area-research', name: 'Research' });
    assert.equal(local.sync.db.known['space/area-research'].deleted, true);
  } finally { await at.close(); }
});

test('a device name is safe for Atlas', () => {
  assert.equal(deviceName('LAPTOP-Florian_01'), 'laptop-florian-01');
  assert.equal(deviceName('...'), 'device');
  assert.match(deviceName('a'.repeat(80)), /^[a-z0-9][a-z0-9-]{0,62}$/);
});
