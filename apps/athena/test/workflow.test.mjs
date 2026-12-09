import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { openStore } from '../../hermes/lib/sync.mjs';
import { addMessage, openChats } from '../../hermes/lib/chats.mjs';
import { createServer as mnemoServer } from '../../mnemo/server.mjs';
import { createEvidence } from '../lib/evidence.mjs';
import { waitingServer } from '../lib/http.mjs';
import { waitingService } from '../lib/waiting.mjs';

const line = '| [[Robin]] | Signed plan | Friday |';
const canonical = ['# Waiting on a person', '## Office', line, '# Waiting on a trigger', '## Office', line, ''].join('\n');
const original = 'I have a copy. ' + ' '.repeat(140) + 'The signature is on a separate sheet.';
const base = server => 'http://127.0.0.1:' + server.address().port;

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return base(server);
}

test('published evidence, Mnemo roster context, clarification, and canonical Hestia write', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-waiting-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hermesDir = path.join(dir, 'hermes');
  const hestiaDir = path.join(dir, 'hestia');
  fs.mkdirSync(hestiaDir);
  const env = (key, value) => {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  };
  env('APP_AI_DATA', hestiaDir);
  env('ATLAS_CONNECTIONS_DIR', path.join(dir, 'connections'));
  env('HERMES_OUTLOOK_CREDENTIAL_DIR', path.join(dir, 'outlook-credentials'));
  env('HERMES_NO_SYNC', '1');
  env('HERMES_DATA', hermesDir);
  env('HERMES_KEY', 'disposable-key');
  env('HOST', '127.0.0.1');
  env('PORT', '0');
  const brain = await import('../../hestia/server/brain.js');
  const hestia = await import('../../hestia/server/athena.js');
  const cards = await import('../../hestia/server/clarifications.js');
  const store = await import('../../hestia/server/store.js');
  const { fileOnce } = await import('../../hestia/server/waitingfor.js');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const remote = path.join(dir, 'vault.git');
  const seed = path.join(dir, 'seed');
  git(dir, 'init', '--bare', '-q', '-b', 'main', remote);
  git(dir, 'init', '-q', '-b', 'main', seed);
  fs.mkdirSync(path.join(seed, 'Core/People'), { recursive: true });
  fs.writeFileSync(path.join(seed, 'Core/Waiting For.md'), canonical);
  fs.writeFileSync(path.join(seed, 'Core/People/Roster.md'), 'Robin coordinates signatures.');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Fixture');
  git(seed, 'push', '-q', remote, 'main');
  const brainDir = path.join(dir, 'brain');
  brain.initBrain({ brainDir, brainRepo: remote, brainBranch: 'main', hiddenPaths: [], protectedPaths: [] });
  assert.equal((await brain.ensureClone()).ready, true);
  git(brainDir, 'config', 'user.name', 'Test');
  git(brainDir, 'config', 'user.email', 'test@example.com');

  const mnemo = await listen(t, mnemoServer({ vaultDir: brainDir }));
  env('MNEMO_URL', mnemo);
  async function startHermes(version) {
    const { server } = await import('../../hermes/server.mjs?fixture=' + version);
    if (!server.address()) await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    return base(server);
  }
  let hermes = await startHermes('baseline');
  const json = async (url, headers) => {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200, url);
    return response.json();
  };
  const prompts = [];
  const evidence = createEvidence({ model: async (_, data) => {
    prompts.push(data);
    return [{ rowId: data.rows[0].id, outcome: 'clarify', reason: 'Separate signature', question: 'Does the separate signature suffice?' }];
  } });
  const service = waitingService({
    dir: path.join(dir, 'athena'),
    note: () => json(mnemo + '/api/note?path=Core/Waiting%20For.md'),
    changes: since => json(hermes + '/api/mail/changes?since=' + since, { 'x-hermes-key': process.env.HERMES_KEY }),
    answers: async () => ({ answers: cards.answers('athena') }),
    ...evidence,
  });
  let athena = await listen(t, waitingServer(service));
  const refresh = () => hestia.refresh({ athena: { url: athena } });
  assert.deepEqual(await json(athena + '/api/health'), { ok: true, app: 'athena', workflow: 'waiting' });
  await service.poll();
  const data = openStore(hermesDir);
  addMessage(data, openChats(hermesDir), { id: 'm1', chat: 'chat', from: 'Robin', date: Date.now() + 1, text: original });
  hermes = await startHermes('published');
  env('HERMES_URL', hermes);
  assert.equal((await fetch(hermes + '/api/mail/changes?since=0')).status, 401);
  await service.poll();
  await service.poll();
  await refresh();
  await refresh();
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0].messages[0].text, original);
  assert.equal(prompts[0].messages[0].messageId, 'm1');
  assert.ok(!prompts[0].summary.includes('signature'));
  assert.ok(prompts[1].notes.some(note => note.path === 'Core/People/Roster.md' && note.text.includes('coordinates signatures')));
  const [thread] = store.listThreads();
  assert.equal(store.listThreads().length, 1);
  assert.equal(thread.card.question, 'Does the separate signature suffice?');
  const item = data.data.items['wa:m1'];
  delete data.data.items['wa:m1'];
  data.save();
  hermes = await startHermes('withdrawn');
  await service.poll();
  await refresh();
  assert.equal(store.listThreads().length, 0);
  data.data.items[item.id] = item;
  data.save();
  hermes = await startHermes('reissued');
  env('HERMES_URL', hermes);
  await service.poll();
  await refresh();
  const [reissued] = store.listThreads();
  assert.notEqual(reissued.card.id, thread.card.id);
  cards.answer(reissued, { choice: 'fulfilled' });

  // Restart from the saved cursor using Athena's production entry point.
  // Its first round reads the saved Hestia answer without invoking a model.
  const hestiaUrl = await listen(t, createServer((req, res) => {
    if (req.url !== '/api/clarifications/answers?source=athena') return res.writeHead(404).end();
    res.end(JSON.stringify({ answers: cards.answers('athena') }));
  }));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('../', import.meta.url), windowsHide: true, stdio: 'ignore',
    env: { ...process.env, ATHENA_CODEX_BIN: path.join(dir, 'no-model'), ATHENA_DATA: path.join(dir, 'athena'),
      ATLAS_URL: 'off', HESTIA_URL: hestiaUrl, PORT: String(port) },
  });
  const exited = once(child, 'exit');
  t.after(async () => { child.kill(); await exited; });
  athena = 'http://127.0.0.1:' + port;
  const until = Date.now() + 15000;
  while (true) {
    const response = await fetch(athena + '/api/waiting/work').catch(() => null);
    if (response?.ok && (await response.json()).resolutions.length) break;
    assert.ok(child.exitCode === null && Date.now() < until, 'Athena startup did not consume the answer');
    await delay(50);
  }
  const work = await refresh();
  const [resolution] = work.list();
  assert.equal(resolution.line, line);
  assert.deepEqual(await fileOnce({ ...work, source: 'Athena' }), { [resolution.id]: 'removed' });
  assert.equal(git(remote, 'show', 'main:Core/Waiting For.md').replaceAll('\r\n', '\n'), canonical.replace(line + '\n', ''));
  assert.deepEqual(await json(athena + '/api/waiting/work'), { requests: [], resolutions: [] });
  const again = await refresh();
  assert.deepEqual(await fileOnce({ ...again, source: 'Athena' }), {});
});
