import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as store from '../server/store.js';
import { buildAppServer } from '../server/apptools.js';
import { mailProgress, planDrafts } from '../server/mail-plan.js';
import { closesOnSend } from '../server/mail.js';

function draft(thread, name, content = '---\ntype: mail\nto: recipient@example.org\nsubject: Test\n---\nHello') {
  fs.mkdirSync(store.artifactsDir(thread.id), { recursive: true });
  fs.writeFileSync(path.join(store.artifactsDir(thread.id), name), content);
  store.scanArtifacts(thread.id, 'claude', { serve: [name] });
}

test('the planning tool counts a missing draft across restart without granting approval', async () => {
  const thread = store.createThread({ title: 'Two replies' });
  store.updateThread(thread.id, { state: 'working' });
  const server = await buildAppServer({ planMailDrafts: ({ names }) => JSON.stringify(planDrafts(thread, names)) });
  const tool = server.tools.find(t => t.name === 'plan_mail_drafts');
  const names = ['First.md', 'Second.md'];
  assert.equal((await tool.handler({ names: ['First.md','FIRST.md'] })).isError, true);
  assert.equal((await tool.handler({ names: ['../First.md'] })).isError, true);
  assert.deepEqual(JSON.parse((await tool.handler({ names })).content[0].text).missing, names);
  draft(thread, names[0]);
  draft(thread, names[1], '# Incomplete');
  store.setMailInfo(thread.id, names[0], { sentAt: Date.now() });
  store.updateThread(thread.id, { state: 'ready' });
  store.loadThreads();
  const current = store.getThread(thread.id);
  const partial = mailProgress(current);
  assert.deepEqual(partial, { names, total: 2, sent: 1, missing: [names[1]] });
  assert.equal(closesOnSend(current, { replyToThreadId: 'T1' }, partial), null);
  assert.equal((await tool.handler({ names: ['First.md'] })).isError, true);
  draft(current, names[1]);
  assert.equal(mailProgress(current).sent, 1);
  assert.deepEqual(mailProgress(current).missing, []);
});

test('older threads count distinct mail files, excluding edits, attachments and saved Gmail drafts from sent', () => {
  const thread = store.createThread({ title: 'Older thread' });
  draft(thread, 'notes.md', '# Notes');
  draft(thread, 'first.md');
  draft(thread, 'second.md');
  store.saveArtifact(thread.id, 'second.md', '---\ntype: mail\nto: other@example.org\n---\nEdited');
  store.setMailInfo(thread.id, 'second.md', { draftId: 'D1' });
  store.setMailInfo(thread.id, 'first.md', { sentAt: Date.now() });
  const status = mailProgress(thread);
  assert.equal(status.total, 2);
  assert.equal(status.sent, 1);
  assert.equal(closesOnSend(thread, { replyToThreadId: 'T1' }, status), null);
  store.setMailInfo(thread.id, 'second.md', { sentAt: Date.now() });
  assert.equal(closesOnSend(thread, {}, mailProgress(thread)), thread);
});
