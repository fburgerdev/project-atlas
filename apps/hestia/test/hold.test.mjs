// Hold everything (hold.js, Florian, 06-12-2026): only a thread working on the Atlas app
// may make the whole app quiet; what runs finishes, everything else waits, the holder and
// its stack's subthreads still start, and the hold ends with the holder's work. Units
// first, then the whole app with the stand-in Claude and bare repos playing GitHub.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, freePort, until } from './helpers.mjs';
import * as gate from '../server/gate.js';
import * as hold from '../server/hold.js';
import { gateLine, resumeText } from '../server/retry.js';

// ---------- units ----------

test('the gate: a hold lets only its owner and the owner\'s subthreads through, and only the owner ends it', () => {
  assert.equal(gate.allows({ id: 'x' }), true, 'nothing locked');
  gate.lockFor('hold', { owner: 'atlas' });
  assert.equal(gate.holder(), 'atlas');
  assert.deepEqual(gate.status(), { locked: true, reason: 'hold', since: gate.status().since, owner: 'atlas' });
  assert.equal(gate.allows({ id: 'atlas' }), true);
  assert.equal(gate.allows({ id: 'sub', stackOf: 'atlas' }), true);
  assert.equal(gate.allows({ id: 'other' }), false);
  assert.equal(gate.allows(null), false);
  assert.equal(gate.release('other'), false, 'nobody else lets it go');
  assert.equal(gate.isLocked(), true);
  assert.equal(gate.release('atlas'), true);
  assert.equal(gate.isLocked(), false);

  // The update lock lets nobody through, and a hold is no reason to let go of it.
  gate.lockFor('update');
  assert.equal(gate.allows({ id: 'atlas' }), false);
  assert.equal(gate.holder(), '');
  assert.equal(gate.release('atlas'), false);
  gate.unlock();
});

test('the words: what a queued turn shows while Atlas holds the app', () => {
  const held = { kind: 'gate', reason: 'hold', until: 0, prompt: 'Draft it', at: new Date(2026, 11, 6, 15, 0).getTime() };
  assert.match(gateLine(held), /Atlas holds the app quiet/);
  assert.match(resumeText(held, new Date(2026, 11, 6, 15, 30).getTime()).note, /Queued for the hold/);
});

test('who may hold: only a thread on the Atlas app, only while it holds the Atlas repo', async () => {
  const threads = {
    atlas: { id: 'atlas', title: 'Atlas', repo: 'fburgerdev/project-atlas' },
    area: { id: 'area', title: 'Area', project: 'Project Atlas' },
    other: { id: 'other', title: 'Other', repo: 'fburgerdev/website-x' },
    sub: { id: 'sub', title: 'Sub', repo: 'fburgerdev/project-atlas', stackOf: 'atlas' },
    brain: { id: 'brain', title: 'Brain', filesItself: true, project: 'Project Atlas' },
  };
  let busy = [{ title: 'Other thread' }];
  const holds = new Set(['atlas']);
  hold.initHold({}, { getThread: (id) => threads[id], holdsRepo: (full, id) => full === 'fburgerdev/project-atlas' && holds.has(id), waitsFor: () => busy });
  assert.equal(hold.offered(threads.atlas), true);
  assert.equal(hold.offered(threads.area), true, 'a thread of the Atlas area');
  assert.equal(hold.offered(threads.other), false);
  assert.equal(hold.offered(threads.sub), false, 'never a subthread');
  assert.equal(hold.offered(threads.brain), false, 'never the brain update');
  assert.match(hold.refusal(threads.area), /Open fburgerdev\/project-atlas/);
  assert.match(hold.refusal(threads.other), /Only a thread working on the Atlas app/);
  await assert.rejects(hold.take('other'), /Only a thread/);

  // Taken: it waits for what runs, and says what it still waits for.
  const first = await hold.take('atlas', { waitMs: 30, pollMs: 10 });
  assert.equal(first.quiet, false);
  assert.deepEqual(first.waitsFor, [{ title: 'Other thread' }]);
  assert.equal(gate.holder(), 'atlas');
  holds.add('area');
  assert.match(hold.refusal(threads.area), /Another thread holds everything/);
  setTimeout(() => { busy = []; }, 30);
  assert.equal((await hold.take('atlas', { waitMs: 2000, pollMs: 10 })).quiet, true, 'called again, it keeps the hold and waits on');
  assert.equal(hold.turnEnded('other'), false);
  assert.equal(hold.turnEnded('atlas'), true);
  assert.equal(gate.isLocked(), false);

  // Never while the app is locked for an update.
  gate.lockFor('update');
  assert.match(hold.refusal(threads.atlas), /locked for the update/);
  gate.unlock();
});

// ---------- against the running app ----------

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-ai-hold-'));
const hub = path.join(dir, 'hub');
const data = path.join(dir, 'data');
const port = await freePort();
const base = `http://localhost:${port}`;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

function bare(name, files) {
  const remote = path.join(hub, 'fburgerdev', `${name}.git`);
  fs.mkdirSync(path.dirname(remote), { recursive: true });
  git(dir, 'init', '--bare', '-b', 'main', remote);
  const seed = path.join(dir, `seed-${name}`);
  git(dir, 'clone', remote, seed);
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true });
    fs.writeFileSync(path.join(seed, f), text);
  }
  git(seed, 'checkout', '-B', 'main');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-m', 'seed');
  git(seed, 'push', 'origin', 'main');
  return remote;
}
const vault = bare('brain', { 'CLAUDE.md': '# vault\n', 'Claude/Instructions.md': '# Instructions\n', 'Core/Projects/Projects Index.md': '# Projects Index\n\n## No area\n' });
bare('project-atlas', { 'README.md': '# atlas\n' });
bare('other', { 'README.md': '# other\n' });

fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ port, batchRepos: [], brainRepo: vault, dataRepo: '', repoBase: hub, cards: { auto: false }, autoMerge: true, repoWaitMs: 1500, limits: { checkMs: 300 }, holdPollMs: 100 }));
const server = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
  env: { ...process.env, APP_AI_FAKE: '1', APP_AI_FAKE_SPEED: '0.05', APP_AI_DATA: data, APP_AI_FAKE_GITHUB: '1' },
  stdio: ['ignore', fs.openSync(path.join(dir, 'server.log'), 'w'), fs.openSync(path.join(dir, 'server.log'), 'a')],
});
test.after(() => { if (process.env.KEEP) console.log(fs.readFileSync(path.join(dir, 'server.log'), 'utf8')); return cleanup(dir, [server]); });

const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const thread = async (id) => (await call('GET', `/api/threads/${id}`)).data;
const lastReply = (t) => (t.messages.filter((m) => m.role === 'assistant').at(-1)?.parts || []).filter((p) => p.type === 'text').map((p) => p.text).join('');
const ready = (id) => until(async () => { const t = await thread(id); return t.thread.state === 'ready' ? t : null; }, `thread ${id} ready`, 45000);
const send = (id, text) => call('POST', `/api/threads/${id}/messages`, { text });
const answers = (t) => t.messages.filter((m) => m.role === 'assistant').length;
// Ready again with one more answer than before.
const answered = (id, n) => until(async () => { const t = await thread(id); return t.thread.state === 'ready' && answers(t) >= n ? t : null; }, `thread ${id} answered ${n}`, 45000);
const block = (name) => fs.writeFileSync(path.join(data, `hold-${name}`), '');
const letGo = (name) => fs.rmSync(path.join(data, `hold-${name}`), { force: true });
const lock = async () => (await call('GET', '/api/update')).data.lock;

test('the app is up', async () => {
  await until(async () => { try { return (await call('GET', '/api/state')).data.brain.brain.ready; } catch { return false; } }, 'brain cloned', 45000);
});

test('end to end: the Atlas thread waits for what runs, holds the rest back, and lets go when its turn ends', async () => {
  const atlas = (await call('POST', '/api/threads', { text: 'Atlas: open it REPO-TEST=project-atlas' })).data.thread;
  const other = (await call('POST', '/api/threads', { text: 'Elsewhere' })).data.thread;
  await ready(atlas.id); await ready(other.id);

  // A thread not on the Atlas app does not get the tool.
  await send(other.id, 'HOLD-TEST');
  assert.match(lastReply(await answered(other.id, 2)), /HOLD-NONE/);

  // Something runs elsewhere; the Atlas thread takes the hold and waits for it.
  block('busy'); block('atlas');
  await send(other.id, 'REPO-TEST=other REPO-HOLD=busy go');
  await until(async () => (await thread(other.id)).thread.state === 'working', 'the other turn runs');
  await send(atlas.id, 'REPO-TEST=project-atlas HOLD-TEST HOLD-WAIT=atlas');
  await until(async () => (await lock()).reason === 'hold', 'the hold is taken', 20000);
  assert.equal((await lock()).owner, atlas.id);

  // A new thread waits as queued for the hold; the running one is not cut off.
  const fresh = (await call('POST', '/api/threads', { text: 'Quick question' })).data.thread;
  const queued = await thread(fresh.id);
  assert.equal(queued.thread.held?.kind, 'gate');
  assert.equal(queued.thread.held?.reason, 'hold');
  assert.equal(queued.messages.filter((m) => m.role === 'assistant').length, 0);

  // The running turn ends; the Atlas thread is quiet now and still holds.
  letGo('busy');
  const done = await answered(other.id, 3);
  assert.equal(done.thread.error, '');
  await until(async () => /quiet/.test((await thread(atlas.id)).thread.activity || ''), 'quiet', 20000);
  assert.equal((await lock()).reason, 'hold');
  assert.equal((await thread(fresh.id)).thread.held?.kind, 'gate', 'still waiting');

  // The Atlas turn ends: the hold goes, and what waited starts by itself.
  letGo('atlas');
  assert.match(lastReply(await answered(atlas.id, 2)), /HOLD-QUIET/);
  await until(async () => !(await lock()).locked, 'the hold ended with the turn', 10000);
  const ran = await answered(fresh.id, 1);
  assert.equal(ran.thread.held, null);
  assert.ok(ran.messages.some((m) => m.role === 'assistant'), 'it ran after the hold');
  assert.match((await thread(atlas.id)).messages.filter((m) => m.event).map((m) => m.text).join('\n'), /held the whole app quiet/);
});
