'use strict';
// Saved logins, kept in one file encrypted with age, as the brain keeps its secrets.
// Writing needs only the public key, so it cannot leak anything; reading needs the
// age identity on this laptop (~/.config/age/brain.agekey, the one Dot uses).
// The values live in memory only while the browser runs. Without the key the store
// stays locked and never writes, so it cannot overwrite logins it could not read.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const RECIPIENT = 'age17zskf4l5q76rt7takg6l4dv2g0p0u73736zg8jdfaya8yuzm0ysse9vhvw';
const DEFAULT_KEY = '~/.config/age/brain.agekey';
const SECOND_LEVEL = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'co.jp', 'co.nz', 'com.br', 'co.at', 'or.at', 'gv.at']);

const age = () => import('age-encryption');

function hostOf(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return '';
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

// "accounts.google.com" -> "google.com"; "login.example.co.uk" -> "example.co.uk"
function baseDomain(host) {
  const labels = host.split('.');
  if (labels.length <= 2 || /^\d+$/.test(labels[labels.length - 1])) return host;
  const lastTwo = labels.slice(-2).join('.');
  return SECOND_LEVEL.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo;
}

// A small CSV reader: quoted fields, doubled quotes, commas and newlines inside quotes.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

class PasswordStore {
  constructor({ file, keyFile = DEFAULT_KEY, recipient = RECIPIENT }) {
    this.file = file;
    this.keyFile = path.resolve(String(keyFile).replace(/^~(?=$|[\\/])/, os.homedir()));
    this.recipient = recipient;
    this.entries = [];
    this.state = 'locked'; // 'ready' once read (or nothing to read), else 'locked'
    this.reason = 'Not loaded yet.';
  }

  status() {
    return { state: this.state, reason: this.reason, count: this.entries.length };
  }

  async identities() {
    const text = fs.readFileSync(this.keyFile, 'utf8');
    const ids = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^AGE-SECRET-KEY-/i.test(l));
    if (!ids.length) throw new Error('the key file holds no age identity');
    return ids;
  }

  async load() {
    let ids;
    try {
      ids = await this.identities();
    } catch (err) {
      this.state = 'locked';
      this.reason = `The age key at ${this.keyFile} cannot be read (${err.code || err.message}), so saved logins stay locked.`;
      return this.status();
    }
    if (!fs.existsSync(this.file)) {
      this.entries = [];
      this.state = 'ready';
      this.reason = '';
      return this.status();
    }
    try {
      const { Decrypter } = await age();
      const d = new Decrypter();
      for (const id of ids) d.addIdentity(id);
      const text = await d.decrypt(new Uint8Array(fs.readFileSync(this.file)), 'text');
      const data = JSON.parse(text);
      this.entries = Array.isArray(data.entries) ? data.entries.filter((e) => e && e.host && typeof e.password === 'string') : [];
      this.state = 'ready';
      this.reason = '';
    } catch (err) {
      this.state = 'locked';
      this.reason = `The saved logins could not be decrypted (${err.message}).`;
    }
    return this.status();
  }

  async save() {
    if (this.state !== 'ready') throw new Error('locked');
    const { Encrypter } = await age();
    const e = new Encrypter();
    e.addRecipient(this.recipient);
    const bytes = await e.encrypt(JSON.stringify({ version: 1, entries: this.entries }));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', bytes);
    fs.renameSync(this.file + '.tmp', this.file);
  }

  // What a list may show: never the password.
  list() {
    return this.entries
      .map(({ id, host, url, name, username, created, lastUsed }) => ({ id, host, url, name, username, created, lastUsed }))
      .sort((a, b) => a.host.localeCompare(b.host) || a.username.localeCompare(b.username));
  }

  get(id) {
    return this.entries.find((e) => e.id === id) || null;
  }

  // Logins for a page: the same host first, then the same site (accounts.google.com
  // for google.com), most recently used first.
  forUrl(url) {
    const host = hostOf(url);
    if (!host || this.state !== 'ready') return [];
    const base = baseDomain(host);
    const score = (e) => (e.host === host ? 2 : baseDomain(e.host) === base ? 1 : 0);
    return this.entries
      .filter((e) => score(e) > 0)
      .sort((a, b) => score(b) - score(a) || (b.lastUsed || 0) - (a.lastUsed || 0));
  }

  // What saving this login would do: 'same', 'update' (new password for a known
  // username) or 'new'.
  check(url, username, password) {
    const host = hostOf(url);
    const found = this.entries.find((e) => e.host === host && e.username === (username || ''));
    if (!found) return 'new';
    return found.password === password ? 'same' : 'update';
  }

  add({ url, username = '', password, name = '' }, now = Date.now()) {
    const host = hostOf(url);
    if (!host || !password) return 'skipped';
    const found = this.entries.find((e) => e.host === host && e.username === username);
    if (found) {
      if (found.password === password) return 'same';
      found.password = password;
      found.updated = now;
      return 'updated';
    }
    this.entries.push({ id: crypto.randomUUID(), host, url, name: name || host, username, password, created: now, updated: now, lastUsed: 0 });
    return 'added';
  }

  markUsed(id, now = Date.now()) {
    const e = this.get(id);
    if (e) e.lastUsed = now;
  }

  remove(id) {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    return this.entries.length < before;
  }

  // Chrome's, Dia's and Edge's export: name,url,username,password,note
  importCsv(text, now = Date.now()) {
    const counts = { added: 0, updated: 0, same: 0, skipped: 0 };
    for (const row of parseCsv(text)) {
      const r = this.add({ url: row.url || row.origin || '', username: row.username || row.login || '', password: row.password || '', name: row.name || '' }, now);
      counts[r] += 1;
    }
    return counts;
  }
}

module.exports = { PasswordStore, RECIPIENT, DEFAULT_KEY, hostOf, baseDomain, parseCsv };
