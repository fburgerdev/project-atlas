// Three independent Hestia homes share only a temporary Git vault. The first
// update fails, its retry moves to another device, and a third owner starts
// with the checkpoints as they were at the exact moment of the vault commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, freePort, until } from './helpers.mjs';

const server = fileURLToPath(new URL('../server/index.js', import.meta.url));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function copyPortable(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of ['threads', 'state.json', 'notes-for-claude.md']) {
    const source = path.join(from, name);
    if (fs.existsSync(source)) fs.cpSync(source, path.join(to, name), { recursive: true });
  }
}

test('a failed brain update follows handover and a crash after commit cannot repeat filing', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hestia-recovery-'));
  const children = [];
  t.after(() => cleanup(dir, children));
  const remote = path.join(dir, 'vault.git');
  const seed = path.join(dir, 'seed');
  git(dir, 'init', '--bare', '-b', 'main', remote);
  git(dir, 'clone', remote, seed);
  fs.mkdirSync(path.join(seed, 'Core'));
  fs.writeFileSync(path.join(seed, 'Core', 'Seed.md'), 'seed\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-m', 'seed');
  git(seed, 'push', 'origin', 'main');

  const checkpoint = Date.now() - 3 * 86400000;
  const requests = [];
  let linked = false;
  const hermes = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname !== '/api/mail/whatsapp/since') return res.writeHead(404).end();
    requests.push(Number(url.searchParams.get('t')));
    res.end(JSON.stringify({ linked, chats: [{ name: 'Sample', messages: [
      { date: new Date(checkpoint + 1).toISOString(), from: 'Sample', text: 'Context only' },
    ] }] }));
  });
  await new Promise(resolve => hermes.listen(0, '127.0.0.1', resolve));
  t.after(() => hermes.close());
  async function start(data) {
    fs.mkdirSync(data, { recursive: true });
    if (!fs.existsSync(path.join(data, 'state.json'))) fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ waLevel: checkpoint }));
    fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({
      cards: { auto: false }, mail: 'hermes', hermes: { url: 'http://127.0.0.1:' + hermes.address().port },
    }));
    const port = await freePort();
    const child = spawn(process.execPath, [server], {
      env: { ...process.env, APP_AI_FAKE: '1', APP_AI_FAKE_SPEED: '0.04', APP_AI_DATA: data,
        HESTIA_PRIVATE_UPLOADS: path.join(data, 'private'), ATLAS_MODEL_FILE:path.join(data,'workspace.json'),
        APP_AI_DATA_REPO: '', APP_AI_BRAIN_REPO: remote, APP_AI_PORT: String(port), ATLAS_URL: 'off' },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    children.push(child);
    async function call(url, body, method = body ? 'POST' : 'GET') {
      const res = await fetch('http://127.0.0.1:' + port + '/api/' + url, {
        method, headers: body && { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
      });
      return res.json();
    }
    await until(async () => (await call('state')).brain.brain.ready, 'vault ready', 5000);
    return call;
  }
  async function extract(call, options = {}) {
    const previous = (await call('brain/runs')).runs[0]?.id;
    const out = await call('brain/extract', options);
    assert.equal(out.started, true, out.reason);
    return until(async () => {
      const [run] = (await call('brain/runs')).runs;
      return run?.finishedAt && run.id !== previous && run;
    }, 'brain update finished', 5000);
  }
  const [a, b, c] = ['a', 'b', 'c'].map(name => path.join(dir, name));
  // A migrated builder uses deferred to keep itself out of the inbox.
  // An old Send and done chat has an inflated counter but every real line
  // is already filed. Neither should be included in this or future batches.
  const closed = { id: 'closed', title: 'Earlier chat', kind: 'chat', state: 'done',
    messageCount: 2, lastUserAt: 2, lastUserTs: 11, updatedAt: 10, doneAt: 12, extractedAt: 13,
    extractedCount: 1, unsent: ['Saved final input'] };
  const last = { id: 'last', role: 'user', text: closed.unsent[0], ts: 10, unanswered: true };
  const builder = { id: 'retired', title: 'Archived worker', kind: 'batch-builder', state: 'ready',
    talosRetired: true, hidden: true, deferred: true, messageCount: 1, lastUserAt: 1, extractedCount: 1 };
  for (const meta of [closed, builder]) {
    const folder = path.join(a, 'threads', meta.id);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'thread.json'), JSON.stringify(meta));
    fs.writeFileSync(path.join(folder, 'messages.jsonl'), JSON.stringify(last) + '\n');
  }
  const laptop = await start(a);
  assert.equal((await laptop('state')).brain.waiting, 1);
  const { thread } = await laptop('threads', { text: 'Discuss the workshop' });
  await until(async () => (await laptop('threads/' + thread.id)).thread.state === 'ready', 'source ready');
  await laptop('pads/notes', { text: 'BRAIN-BLOCK-TEST' }, 'PUT');
  const failed = await extract(laptop);
  assert.equal(failed.status, 'failed');
  assert.ok(!failed.threads.includes(closed.title) && !failed.threads.includes(builder.title));
  const repaired = await laptop('threads/closed');
  assert.equal(repaired.thread.messageCount, 1);
  assert.equal(repaired.thread.lastUserAt, 1);
  assert.equal(repaired.thread.extractedCount, 1);
  assert.equal(repaired.thread.extractedAt, 13);
  assert.equal(repaired.thread.archived, true);
  assert.deepEqual(repaired.thread.unsent, closed.unsent);
  assert.deepEqual(repaired.messages, [last]);
  const folder = path.join(a, 'private', 'thread-count-backups');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]), 'utf8')), closed);
  assert.match(failed.error, /edit denied/);
  assert.equal((await laptop('state')).brain.pendingBatch, true);
  await laptop('pads/notes', { text: 'Some durable note' }, 'PUT');
  copyPortable(a, b);
  assert.equal(fs.existsSync(path.join(b, 'extractions')), false);

  const hub = await start(b);
  // A Git hook takes a point-in-time copy of Hestia state before its commit
  // command returns. This fixture has no private extraction transcripts.
  const hook = path.join(b, 'brain', '.git', 'hooks', 'post-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, [
    '#!/usr/bin/env node',
    "const fs = require('node:fs'), path = require('node:path');",
    copyPortable.toString(),
    'copyPortable(' + JSON.stringify(b) + ', ' + JSON.stringify(c) + ');',
  ].join('\n') + '\n', { mode: 0o755 });
  await hub('settings', { quickByProvider: true }, 'PUT');
  await hub('threads/' + failed.threadId + '/provider', { provider: 'codex' });
  const filed = await extract(hub);
  assert.equal(filed.status, 'updated', filed.error);
  assert.equal(filed.threadId, failed.threadId);
  assert.equal(filed.rebuilt, true);
  assert.equal(filed.waDeferred, true);
  assert.equal((await hub('state')).settings.waLevel, checkpoint);
  assert.equal(fs.existsSync(path.join(b, 'extractions', filed.id, 'transcripts', 'WhatsApp.md')), false);
  const head = git(remote, 'rev-parse', 'main');
  const meta = JSON.parse(fs.readFileSync(path.join(c, 'threads', failed.threadId, 'thread.json'), 'utf8'));
  assert.equal(meta.brainProvider, 'codex', 'retry follows the new provider choice');
  assert.equal(meta.brainReceipt.id, meta.brainBatch);
  assert.doesNotMatch(JSON.stringify(meta.brainReceipt), /durable note|workshop/);
  assert.ok(git(remote, 'log', '-1', '--format=%b').includes('Hestia-Batch: ' + meta.brainReceipt.token));
  fs.appendFileSync(path.join(c, 'notes-for-claude.md'), '\nFuture note');

  const restarted = await start(c);
  const recovered = await extract(restarted);
  assert.equal(recovered.status, 'updated', recovered.error);
  assert.equal(recovered.threadId, failed.threadId);
  assert.equal(recovered.commit, head);
  assert.equal(git(remote, 'rev-parse', 'main'), head);
  assert.equal((await restarted('pads/notes')).text, 'Future note');
  const status = (await restarted('state')).brain;
  assert.equal(status.waiting, 0);
  assert.equal(status.pendingBatch, false);
  assert.equal(recovered.waDeferred, true);
  assert.equal((await restarted('state')).settings.waLevel, checkpoint);
  linked = true;
  const selection = path.join(c,'workspace.json');
  fs.writeFileSync(selection, JSON.stringify({provider:'claude'}));
  const caughtUp = await extract(restarted, {provider:'codex'});
  assert.equal((await restarted('threads/' + caughtUp.threadId)).thread.brainProvider,'claude');
  assert.equal(caughtUp.waDeferred, false, caughtUp.error);
  assert.deepEqual(requests, [checkpoint, checkpoint, checkpoint]);
  assert.equal((await restarted('state')).settings.waLevel, caughtUp.startedAt);
  const chat = 'threads/' + thread.id;
  const before = (await restarted(chat)).thread;
  fs.writeFileSync(selection, JSON.stringify({provider:'codex'}));
  assert.equal((await restarted('state')).settings.automaticProvider,'codex');
  assert.match((await restarted(chat + '/provider', {provider:'claude'})).error,/Atlas/);
  await restarted(chat + '/messages', {text:'Another test message',tier:'high'});
  await until(async () => {
    const current = (await restarted(chat)).thread;
    return current.state === 'ready' && current.lastTier === 'codex-high' && current.sessionProvider === 'codex' && current.sessionId !== before.sessionId;
  }, 'existing thread restarted on workspace provider', 5000);
  assert.match(fs.readFileSync(path.join(c, 'extractions', caughtUp.id, 'transcripts', 'WhatsApp.md'), 'utf8'), /Context only/);
});
