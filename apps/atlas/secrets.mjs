// Credentials, encrypted with age to Florian's key, so they can live in data-atlas next to the registry.
// Uses the `age` tool (on the PATH, or ATLAS_AGE). The identity (private key) file is found at ATLAS_AGE_IDENTITY,
// else where Dot keeps it (secretsKey in Dot's config.json), then in the user's age config directory.
// Values go through stdin and are never logged.

import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const AGE = process.env.ATLAS_AGE || 'age';
const KEYGEN = process.env.ATLAS_AGE_KEYGEN || 'age-keygen';

const expand = (p) => (p && /^~[\\/]/.test(p) ? path.join(os.homedir(), p.slice(2)) : p);

export function findIdentity() {
  if (process.env.ATLAS_AGE_IDENTITY) return expand(process.env.ATLAS_AGE_IDENTITY);
  const dotConfigs = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'app-ai', 'config.json'),
    path.join(os.homedir(), '.local', 'share', 'app-ai', 'config.json'),
  ].filter(Boolean);
  for (const f of dotConfigs) {
    try { const k = expand(String(JSON.parse(readFileSync(f, 'utf8')).secretsKey || '').trim()); if (k && existsSync(k)) return k; } catch {}
  }
  const configHome = process.platform === 'win32' ? process.env.APPDATA : process.env.XDG_CONFIG_HOME;
  const standard = path.join(configHome || path.join(os.homedir(),'.config'),'age','keys.txt');
  return existsSync(standard) ? standard : null;
}

function pipe(bin, args, input) {
  return new Promise((resolve) => {
    let out = '', err = '';
    const child = spawn(bin, args, { windowsHide: true });
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => resolve({ ok: false, out: '', err: e.message }));
    child.on('close', (code) => resolve({ ok: code === 0, out, err: err.trim() }));
    child.stdin.end(input ?? '');
  });
}

export function createSecrets() {
  const identity = findIdentity();
  let recipient = process.env.ATLAS_AGE_RECIPIENT || null;
  const state = { available: false, reason: '', recipient: null };

  async function init() {
    if (!identity) { state.reason = 'no age key found (set ATLAS_AGE_IDENTITY)'; return state; }
    if (!recipient) {
      recipient = await new Promise((res) => execFile(KEYGEN, ['-y', identity], { windowsHide: true }, (e, out) => res(e ? null : out.trim().split(/\r?\n/)[0])));
    }
    if (!recipient || !recipient.startsWith('age1')) { state.reason = `could not read the public key with ${KEYGEN}`; return state; }
    const probe = await pipe(AGE, ['-a', '-r', recipient], 'probe');
    if (!probe.ok) { state.reason = `the age tool did not run (${probe.err.split('\n')[0]})`; return state; }
    Object.assign(state, { available: true, reason: '', recipient });
    return state;
  }

  const need = () => { if (!state.available) throw new Error('credentials are off: ' + state.reason); };

  return {
    state,
    init,
    // object -> ASCII-armoured age text
    async encrypt(obj) {
      need();
      const r = await pipe(AGE, ['-a', '-r', recipient], JSON.stringify(obj));
      if (!r.ok) throw new Error('age could not encrypt');
      return r.out;
    },
    // ASCII-armoured age text -> object
    async decrypt(text) {
      need();
      const r = await pipe(AGE, ['-d', '-i', identity], text);
      if (!r.ok) throw new Error('age could not decrypt (wrong key?)');
      return JSON.parse(r.out);
    },
    // One `name: value` line from an age-encrypted text file (the brain's Core/Secrets.md.age).
    async lineFrom(file, name) {
      need();
      const out = await new Promise((res) => execFile(AGE, ['-d', '-i', identity, file], { windowsHide: true, maxBuffer: 1 << 20 }, (e, o) => res(e ? null : o)));
      if (out === null) throw new Error('could not decrypt ' + path.basename(file));
      // Lines are `name: value`, sometimes as a list item (`- name: value`).
      const line = out.split(/\r?\n/).map((l) => l.trim().replace(/^[-*]\s+/, '')).find((l) => l.toLowerCase().startsWith(name.toLowerCase() + ':'));
      if (!line) throw new Error(`no "${name}" in ${path.basename(file)}`);
      return line.slice(line.indexOf(':') + 1).trim();
    },
  };
}
