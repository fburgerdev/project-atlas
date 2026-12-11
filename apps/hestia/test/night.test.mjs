// Sleep time, since 07-12-2026 (runner.js, holdForNight): Claude is away, the app stays
// open. What Florian sends waits and goes to Claude when the sleep time ends; a turn that
// was already running finishes and does not take it in. Units first, then the whole app.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, freePort, until } from './helpers.mjs';
import { holdLine, resumeText, interruptedText } from '../server/retry.js';
import { sleepEnd } from '../server/runner.js';

test('a night hold: when it ends, what it shows, and what Claude gets', () => {
  const sleep = { on: true, from: '00:00', to: '08:00' };
  assert.equal(sleepEnd(sleep, new Date(2026, 11, 8, 1, 30).getTime()), new Date(2026, 11, 8, 8, 0).getTime());
  assert.equal(sleepEnd({ ...sleep, from: '23:00', to: '07:00' }, new Date(2026, 11, 7, 23, 30).getTime()), new Date(2026, 11, 8, 7, 0).getTime());
  const held = { kind: 'night', until: new Date(2026, 11, 8, 8, 0).getTime(), prompt: 'Sort the idea for the band', at: new Date(2026, 11, 8, 1, 30).getTime() };
  assert.match(holdLine(held, new Date(2026, 11, 8, 2, 0).getTime()), /^Sleep time: sends at 08:00/);
  const { prompt, note } = resumeText(held, new Date(2026, 11, 8, 8, 0).getTime());
  assert.match(prompt, /during his sleep time[\s\S]*Sort the idea for the band$/);
  assert.match(note, /sent it when the sleep time ended/);
  assert.equal(interruptedText(held, 'and one more'), 'Sort the idea for the band\n\nand one more');
});

// ---------- against the running app ----------

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-ai-night-'));
const remote = path.join(dir, 'vault.git');
const seed = path.join(dir, 'seed');
const data = path.join(dir, 'data');
const port = await freePort();
const base = `http://localhost:${port}`;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

git(dir, 'init', '--bare', '-b', 'main', remote);
git(dir, 'clone', remote, seed);
for (const d of ['Core', 'Claude']) fs.mkdirSync(path.join(seed, d), { recursive: true });
fs.writeFileSync(path.join(seed, 'CLAUDE.md'), '# vault\n');
fs.writeFileSync(path.join(seed, 'Claude', 'Instructions.md'), '# Instructions\n');
git(seed, 'checkout', '-B', 'main');
git(seed, 'add', '-A');
git(seed, 'commit', '-m', 'seed');
git(seed, 'push', 'origin', 'main');

fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ cards: { auto: false }, limits: { checkMs: 100 } }));
const env = { ...process.env, APP_AI_FAKE: '1', APP_AI_FAKE_SPEED: '0.05', APP_AI_NIGHT: '1', APP_AI_DATA: data, APP_AI_BRAIN_REPO: remote, APP_AI_DATA_REPO: '', APP_AI_PORT: String(port) };
const server = spawn(process.execPath, [path.join(root, 'server', 'index.js')], { env, stdio: ['ignore', fs.openSync(path.join(dir, 'server.log'), 'a'), 'inherit'] });
test.after(() => { if (process.env.KEEP) console.log(fs.readFileSync(path.join(dir, 'server.log'), 'utf8')); return cleanup(dir, [server]); });

const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const thread = async (id) => (await call('GET', `/api/threads/${id}`)).data;
const answers = (t) => t.messages.filter((m) => m.role === 'assistant');
const settled = (id, n) => until(async () => { const t = await thread(id); return t.thread.state === 'ready' && answers(t).length >= n ? t : null; }, `thread ${id} ready with ${n} answers`);
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

test('at sleep time: the running turn finishes, what he sends waits, and goes out when it ends', async () => {
  await until(async () => (await call('GET', '/api/state')).data?.brain.brain.ready, 'brain ready');
  // A turn that started before the sleep time.
  await call('PUT', '/api/settings', { sleep: { on: false } });
  const slow = (await call('POST', '/api/threads', { text: 'Render the long one SLOW-TEST' })).data.thread.id;
  await until(async () => (await thread(slow)).thread.state === 'working', 'the slow turn runs');

  // The sleep time starts now and lasts two hours.
  const now = Date.now();
  await call('PUT', '/api/settings', { sleep: { on: true, from: hhmm(new Date(now - 60_000)), to: hhmm(new Date(now + 2 * 3600_000)) } });

  // A new thread waits; it is not answered.
  const idea = (await call('POST', '/api/threads', { text: 'An idea for the band' })).data.thread.id;
  const waiting = await thread(idea);
  assert.equal(waiting.thread.held?.kind, 'night');
  assert.match(waiting.thread.activity, /^Sleep time: sends at/);
  // More of his words join it.
  await call('POST', `/api/threads/${idea}/messages`, { text: 'and make it quiet' });
  assert.equal((await thread(idea)).thread.held?.kind, 'night');

  // Written into the running thread: that turn finishes without it.
  await call('POST', `/api/threads/${slow}/messages`, { text: 'also check the colours' });
  // After the turn, the message waits for the morning as a hold of its own.
  const done = await until(async () => { const t = await thread(slow); return answers(t).length >= 1 && t.thread.held?.kind === 'night' ? t : null; }, 'the turn ended and the message waits');
  assert.equal(done.thread.error, '');
  assert.equal(answers(done).length, 1, 'the night message started nothing');
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(answers(await thread(idea)).length, 0, 'nothing went out at night');

  // The sleep time ends: both go to Claude.
  await call('PUT', '/api/settings', { sleep: { on: false } });
  const morning = await settled(idea, 1);
  assert.equal(morning.thread.held, null);
  assert.match(morning.messages.filter((m) => m.supervisor).map((m) => m.text).join('\n'), /Written during sleep time/);
  await settled(slow, 2);
});
