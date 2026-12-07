// Imports a Dia export (spaces and tabs) and a browser's password CSV into the
// browser's data folder; the browser sends it to Atlas at its next start (it notices the
// change against its sync.json). Run it while the browser is closed:
//   node scripts/import-data.mjs [--dia export.md] [--passwords export.csv]
// It prints counts only, never a login.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const S = require('../src/main/state.js');
const { importDia } = require('../src/main/dia.js');
const { PasswordStore } = require('../src/main/passwords.js');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const profile = process.env.APP_BROWSER_DATA || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'app-browser');
const dataDir = path.join(profile, 'data');

// Chromium holds its lockfile while the browser runs; renaming it fails then.
const lock = path.join(profile, 'lockfile');
if (fs.existsSync(lock)) {
  try {
    fs.renameSync(lock, lock + '.check');
    fs.renameSync(lock + '.check', lock);
  } catch {
    console.error('The browser is running. Close it, then run this again.');
    process.exit(1);
  }
}

fs.mkdirSync(dataDir, { recursive: true });
for (const name of ['state.json', 'history.json']) {
  const old = path.join(profile, name);
  if (fs.existsSync(old) && !fs.existsSync(path.join(dataDir, name))) fs.renameSync(old, path.join(dataDir, name));
}

const stateFile = path.join(dataDir, 'state.json');
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const state = S.loadState(read(stateFile));

if (opt('--dia')) {
  const c = importDia(state, fs.readFileSync(opt('--dia'), 'utf8'));
  fs.writeFileSync(stateFile, JSON.stringify(S.serialize(state), null, 1));
  console.log(`Dia: ${c.spaces} new spaces, ${c.pinned} pinned tabs, ${c.tabs} tabs, ${c.skipped} already there`);
}

if (opt('--passwords')) {
  const store = new PasswordStore({ file: path.join(dataDir, 'logins.age'), keyFile: state.settings.ageKey || undefined });
  const st = await store.load();
  if (st.state !== 'ready') {
    console.error(`Logins locked: ${st.reason}`);
    process.exit(1);
  }
  const c = store.importCsv(fs.readFileSync(opt('--passwords'), 'utf8'));
  await store.save();
  console.log(`Passwords: ${c.added} added, ${c.updated} updated, ${c.same} already there, ${c.skipped} without a password; ${store.entries.length} in total`);
}

console.log('Saved in the data folder; Odysseus syncs it with Atlas when it next starts.');
