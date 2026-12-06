import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { validSecret, deviceFile, deviceIndex, handoverScript, kindOf } from '../connections.mjs';

const google = { type: 'google', client_id: 'cid', client_secret: 'cs', refresh_token: 'rt', scope: 's', email: 'me@x' };

test('credentials are checked before they are stored', () => {
  assert.equal(validSecret({ type: 'key', key: 'sk-ant-123456789' }), true);
  assert.equal(validSecret({ type: 'key', key: 'short' }), false);
  assert.equal(validSecret(google), true);
  assert.equal(validSecret({ ...google, refresh_token: '' }), false);
  assert.equal(kindOf({ id: 'claude' }), 'key');
  assert.equal(kindOf({ id: 'google' }), 'google');
  assert.equal(kindOf({ id: 'tailscale' }), 'none');
});

test('a device file carries what an app needs, and the index maps capabilities', () => {
  const f = deviceFile({ id: 'google', name: 'Google', provides: 'google' }, google);
  assert.equal(f.refresh_token, 'rt');
  assert.equal(f.token_uri, 'https://oauth2.googleapis.com/token');
  const reg = { connections: [
    { id: 'claude', provides: 'llm', handedTo: ['pi'] },
    { id: 'chatgpt', provides: 'llm', handedTo: ['pi', 'laptop'] },
    { id: 'google', provides: 'google', handedTo: ['laptop'] },
  ] };
  assert.deepEqual(deviceIndex(reg, 'pi'), { llm: ['claude', 'chatgpt'] });
});

test('the handover script carries values base64-encoded, never in clear', () => {
  const s = handoverScript({ put: [{ id: 'claude', file: { key: 'sk-ant-SECRETVALUE' } }], remove: ['google'], index: { llm: ['claude'] } });
  assert.doesNotMatch(s, /SECRETVALUE/);
  assert.match(s, /umask 077/);
  assert.match(s, /rm -f "\$d\/google\.json"/);
  assert.match(s, /ATLAS:DONE/);
  assert.throws(() => handoverScript({ put: [{ id: '../x', file: {} }] }));
});

test('the script really writes the files (where bash and base64 exist)', (t) => {
  try { execFileSync('bash', ['-c', 'command -v base64']); } catch { return t.skip('no bash'); }
  const home = mkdtempSync(path.join(tmpdir(), 'atlas-home-'));
  const s = handoverScript({ put: [{ id: 'claude', file: { key: 'k-123456789' } }], index: { llm: ['claude'] } });
  const out = execFileSync('bash', ['-s'], { input: s, env: { ...process.env, HOME: home }, encoding: 'utf8' });
  assert.match(out, /ATLAS:DONE/);
  assert.equal(JSON.parse(readFileSync(path.join(home, '.config/atlas/connections/claude.json'), 'utf8')).key, 'k-123456789');
  assert.deepEqual(JSON.parse(readFileSync(path.join(home, '.config/atlas/connections/index.json'), 'utf8')), { llm: ['claude'] });
});

test('atlas-connect reads keys and renews sign-ins', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'atlas-conn-'));
  writeFileSync(path.join(dir, 'claude.json'), JSON.stringify({ id: 'claude', type: 'key', key: 'k-1' }));
  writeFileSync(path.join(dir, 'google.json'), JSON.stringify({ id: 'google', name: 'Google', type: 'google', token_uri: 'https://t', client_id: 'c', client_secret: 's', refresh_token: 'r' }));
  writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ llm: ['claude'], google: ['google'] }));
  process.env.ATLAS_CONNECTIONS_DIR = dir;
  const { apiKey, accessToken, connection } = await import('../client/atlas-connect.mjs?' + Date.now());
  assert.equal(apiKey('llm'), 'k-1');
  assert.equal(apiKey('claude'), 'k-1');
  assert.equal(connection('music'), null);
  let calls = 0;
  globalThis.fetch = async (url, opts) => { calls++; assert.match(String(opts.body), /refresh_token=r/); return { ok: true, json: async () => ({ access_token: 'at', expires_in: 3600 }) }; };
  assert.equal(await accessToken('google'), 'at');
  assert.equal(await accessToken('google'), 'at');
  assert.equal(calls, 1, 'the token is cached until it nearly expires');
});
