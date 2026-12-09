import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DATA_DIR } from '../server/config.js';
import * as brain from '../server/brain.js';
import * as store from '../server/store.js';
import { reconcile, answer, answers } from '../server/clarifications.js';
import { applyEvents, fileOnce } from '../server/waitingfor.js';
import { active, refresh } from '../server/athena.js';
import { clarificationCard } from '../public/clarification.js';

const request = { id: 'one', question: 'Did the document arrive?', person: 'Sam', waitingOn: 'Document', reason: 'Sam offered to send it' };
const line = '| Sam | Document | Friday |';
const resolution = { id: 'decision', section: 'Office', person: 'Sam', waitingOn: 'Document', line };
const linked = { ...resolution, person: '[[Sam Example|Sam]]', waitingOn: 'Document A \\| B',
  line: '| [[Sam Example|Sam]] | Document A \\| B | Friday |  ' };

test('one question per source and ID, immutable answers after reload, stale cards withdrawn', () => {
  reconcile('alpha', [request, request]);
  reconcile('beta', [request]);
  reconcile('alpha', [request]);
  assert.equal(store.listThreads().length, 2);
  const [a, b] = store.listThreads();
  reconcile('beta', [{ ...request, reason: 'Different evidence' }]);
  assert.throws(() => answer(b, { choice: 'fulfilled' }), /question changed/);
  answer(a, { choice: 'text', text: '  By post  ' });
  store.loadThreads();
  reconcile('alpha', []);
  reconcile('alpha', [request]);
  const final = store.getThread(a.id);
  store.createThread({ kind: 'card', title: request.question, card: { ...request, type: 'clarification', source: 'alpha' } });
  reconcile('alpha', [request]);
  assert.equal(store.listThreads().filter(t => t.card.source === 'alpha').length, 1);
  assert.equal(answer(final, { choice: 'text', text: 'By post' }), final);
  assert.throws(() => answer(final, { choice: 'keep' }), /final answer/);
  assert.deepEqual(answers('alpha'), [{ id: 'one', choice: 'text', text: 'By post' }]);
  reconcile('beta', []);
  assert.throws(() => answer(store.getThread(b.id), { choice: 'fulfilled' }), /withdrawn/);
  assert.deepEqual(answers('beta'), []);
});

test('resolution removes only one exact row in its section, including on replay', () => {
  const apply = text => applyEvents(text, [{ ...resolution, kind: 'resolution' }]);
  const original = ['# Waiting on a person', '## Office', line, '## Personal', line, '# Waiting on a trigger', '## Office', line].join('\r\n');
  const first = apply(original);
  assert.equal(first.text, original.replace('## Office\r\n' + line, '## Office'));
  assert.equal(apply(first.text).results.decision, 'gone');
  assert.equal(apply(original.replace(line, line + ' extra')).results.decision, 'gone');
  const duplicate = original.replace(line, line + '\r\n' + line);
  assert.equal(apply(duplicate).text, duplicate);
  assert.equal(apply(duplicate).results.decision, 'ambiguous');
});

test('Markdown pipe syntax, exact sections and mixed line endings survive resolution', () => {
  const apply = text => applyEvents(text, [{ ...linked, kind: 'resolution' }]);
  const prefix = '# Waiting on a person\r\n## Other\n' + linked.line + '\r\n## Office\n';
  const edited = linked.line.replace('Friday', 'Tuesday');
  const suffix = edited + '\r\n# Waiting on a trigger\n## Office\r\n' + linked.line;
  assert.deepEqual(apply(prefix + linked.line + '\r\n' + suffix), { text: prefix + suffix, results: { decision: 'removed' } });
  assert.deepEqual(apply(prefix + suffix), { text: prefix + suffix, results: { decision: 'gone' } });
  const duplicates = prefix + linked.line + '\n' + linked.line + '\r\n' + suffix;
  assert.deepEqual(apply(duplicates), { text: duplicates, results: { decision: 'ambiguous' } });
});

test('provider outage preserves cards and cutover, failed acknowledgement replays the committed result', async t => {
  let outage = false;
  let failAck = true;
  const applied = [];
  const server = http.createServer(async (req, res) => {
    if (outage) { res.writeHead(503).end(); return; }
    if (req.url === '/api/waiting/work') { res.end(JSON.stringify({ requests: [request], resolutions: [linked] })); return; }
    if (req.url === '/api/waiting/applied') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      applied.push(JSON.parse(raw));
      res.writeHead(failAck ? 500 : 200).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const config = { athena: { url: 'http://127.0.0.1:' + server.address().port } };
  const work = await refresh(config);
  assert.equal(work.list().length, 1);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const remote = path.join(DATA_DIR, 'vault.git');
  const seed = path.join(DATA_DIR, 'seed');
  const brainDir = path.join(DATA_DIR, 'vault');
  git(DATA_DIR, 'init', '--bare', '-q', '-b', 'main', remote);
  git(DATA_DIR, 'init', '-q', '-b', 'main', seed);
  fs.mkdirSync(path.join(seed, 'Core'));
  fs.writeFileSync(path.join(seed, 'Core', 'Waiting For.md'), '# Waiting on a person\n## Office\n| Person | Waiting on | Chase by |\n|---|---|---|\n' + linked.line + '\n');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'seed');
  git(seed, 'push', '-q', remote, 'main');
  brain.initBrain({ brainDir, brainRepo: remote, brainBranch: 'main', hiddenPaths: [], protectedPaths: [] });
  assert.equal((await brain.ensureClone()).ready, true);
  git(brainDir, 'config', 'user.name', 'Test');
  git(brainDir, 'config', 'user.email', 'test@example.com');
  await brain.withWriter('another writer', async () => {
    assert.deepEqual(await fileOnce({ ...work, source: 'Athena' }), {});
    assert.equal(applied.length, 0);
  });
  const results = await fileOnce({ ...work, source: 'Athena', done: async (id, result) => {
    if (git(remote, 'show', 'main:Core/Waiting For.md').includes(linked.person)) throw new Error('row still present');
    await work.done(id, result);
  } });
  assert.deepEqual(results, { decision: 'removed' });
  assert.equal(applied.length, 1);
  outage = true;
  await assert.rejects(refresh(config));
  assert.ok(active());
  const asked = { id: 'asked', kind: 'asked', section: 'Office', person: 'Sam', waitingOn: 'Document', chaseBy: 'Friday' };
  const legacy = { ...resolution, kind: 'answered' };
  const hermesRound = events => fileOnce({ list: async () => events, done: async () => {} });
  assert.deepEqual(await hermesRound([asked]), { asked: 'added' });
  assert.deepEqual(await hermesRound([legacy]), {});
  assert.ok(git(remote, 'show', 'main:Core/Waiting For.md').includes(line));
  assert.equal(store.listThreads().filter(t => t.card.source === 'athena').length, 1);
  outage = failAck = false;
  assert.deepEqual((await refresh(config)).list(), []);
  assert.deepEqual(applied, Array(2).fill({ id: resolution.id, result: 'removed' }));
});

test('the rendered controls submit both choices and custom text', async () => {
  const nodes = [];
  const h = (tag, attrs, ...children) => {
    const node = { tag, ...attrs, children, value: '', focus() {} };
    nodes.push(node);
    return node;
  };
  const submissions = [];
  clarificationCard(h, request, input => submissions.push(input), assert.fail);
  const click = label => nodes.find(n => n.tag === 'button' && n.children.includes(label)).onclick();
  await click('Mark fulfilled');
  await click('Keep waiting');
  await click('Submit answer');
  nodes.find(n => n.tag === 'textarea').value = ' On Monday ';
  await click('Submit answer');
  assert.deepEqual(submissions, [{ choice: 'fulfilled' }, { choice: 'keep' }, { choice: 'text', text: 'On Monday' }]);
});
