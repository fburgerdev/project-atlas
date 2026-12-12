import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as store from '../server/store.js';
import * as talos from '../server/talos.js';
import { ledger } from '../server/buildguard.js';
import { initRunner, sendMessage } from '../server/runner.js';
import { buildAppServer } from '../server/apptools.js';
import { toSdkServers } from '../server/providers/claude.js';
import { toDynamicTools } from '../server/providers/codexthread.js';
import { initQueue, queueOrder } from '../server/queue.js';

process.env.TALOS_LEGACY_EXECUTION = '1';

test('both providers expose the same Markdown handoff to an ordinary chat', async () => {
  const app = await buildAppServer({ repoTools: { plans: () => [], handoff: args => args.title } });
  const claude = await toSdkServers({ app });
  assert.ok(claude.app.instance._registeredTools.implement_markdown);
  const codex = toDynamicTools({ app });
  assert.ok(codex.specs[0].tools.find(t => t.name === 'implement_markdown'));
  const result = await codex.handlers.get('app/implement_markdown')({title: 'Plan'});
  assert.equal(JSON.parse(result.content[0].text), 'Plan');
});

test('discussion, delayed handoff, retry after revision, chat and independent plan outcomes', async () => {
  initRunner({ fake: true });
  initQueue({fake: true, queue: {}});
  const t = store.createThread({ title: 'Discuss the importer', fields: {repo: 'fburgerdev/importer'} });
  const artifact = 'Import steps.md', exact = '\ufeff# Import\r\n\r\nKeep this whitespace.  \r\n';
  fs.writeFileSync(path.join(store.artifactsDir(t.id), artifact), '# Draft');
  store.scanArtifacts(t.id, 'you', {serve: [artifact]});
  store.updateThread(t.id, {state: 'working'});
  sendMessage(t.id, 'Can we discuss the steps first?');
  store.saveArtifact(t.id, artifact, exact);
  sendMessage(t.id, 'How does the importer work?');
  assert.equal(ledger.read().length, 0);
  sendMessage(t.id, 'Let’s get that importer running.');
  const args = { title: 'Importer', scopes: ['src/import'], artifact };
  const receipt = talos.handoff(t, args);
  store.saveArtifact(t.id, artifact, '# Next revision');
  assert.deepEqual(talos.handoff(t, args), receipt);
  const [first] = ledger.read();
  assert.equal(first.markdown, exact);
  assert.deepEqual(first.artifact, {name: artifact, version: 2});
  assert.equal(receipt.link, '/talos/#' + first.id);
  assert.throws(() => talos.handoff(t, {...args, version: 12}), /unavailable/);
  assert.throws(() => talos.handoff(t, {...args, markdown: 'two inputs'}), /exactly one/);
  sendMessage(t.id, 'While it builds, why do we need that column?');
  assert.match(t.pending.at(-1), /column/);
  assert.deepEqual(talos.handoff(t, {...args, version: 2}), receipt);
  assert.equal(t.talosWaiting, true);
  store.updateThread(t.id, {state: 'ready'});
  assert.ok(!queueOrder().includes(t.id));
  const otherText = '# Export\n\nWrite CSV.\n';
  const second = talos.handoff(t, {title: 'Exporter', markdown: otherText, scopes: ['src/export']});
  const sent = [];
  const send = (id, text, {eventId}) => {
    sent.push(text);
    store.appendMessage(id, {id: eventId, role: 'user', text, auto: true});
    store.updateThread(id, {state: 'working'});
  };
  await talos.pump(send);
  await talos.pump(send);
  assert.equal(sent.length, 2);
  assert.ok(sent.some(text => text.endsWith(exact)));
  assert.ok(sent.some(text => text.endsWith(otherText)));
  function mark(id, status) {
    ledger.change(plans => {
      const row = plans.find(p => p.id === id);
      row.status = status;
      row.activity.push({status, step: status, detail: ''});
      return row;
    });
  }
  mark(second.id, 'merged');
  await talos.pump(send);
  assert.equal(t.talosWaiting, true);
  assert.equal(t.talosLatest, first.id);
  mark(first.id, 'decision');
  await talos.pump(send);
  assert.ok(queueOrder().includes(t.id));
  talos.action(first.id, 'answer', null, 'Use the existing column.');
  assert.equal(t.talosWaiting, true);
  mark(first.id, 'merged');
  await talos.pump(send);
  assert.ok(queueOrder().includes(t.id));
});
