import test from 'node:test';
import assert from 'node:assert/strict';
import * as store from '../server/store.js';
import { ledger, setBuildOwner } from '../server/buildguard.js';
import { overview, propose, pump, action } from '../server/talos.js';
import { approval } from '../../talos/plans.mjs';

process.env.TALOS_LEGACY_EXECUTION = '1';

test('delete before dispatch holds dependents until waived, dispatch before delete protects work', async () => {
  const source = store.createThread({ title: 'Planning' });
  const draft = propose(source, { repo: 'o/r', title: 'A', markdown: '# A', scopes: ['a'] });
  assert.equal(overview().find(p => p.id === draft.id).status, 'draft');
  setBuildOwner(() => false);
  assert.throws(() => action(draft.id, 'delete'), /owner/);
  setBuildOwner(() => true);
  action(draft.id, 'delete');
  assert.equal(source.talosDraft, null);
  assert.ok(!overview().some(p => p.id === draft.id));

  const a = ledger.change(plans => approval(plans, draft, source.id, draft.id));
  const dependentSource = store.createThread({ title: 'Dependent' });
  const b = ledger.change(plans => approval(plans, { ...draft, title: 'B', proposed: [a.id] }, dependentSource.id, 'b'));
  store.updateThread(source.id, { talosLatest: a.id, talosWaiting: true });
  action(a.id, 'delete');
  assert.equal(source.talosWaiting, false);
  const send = id => store.updateThread(id, { state: 'working' });
  await pump(send);
  const held = overview().find(p => p.id === b.id);
  assert.deepEqual(held.deleted, [a.id]);
  assert.equal(held.next, 'Florian');
  assert.equal(held.builder, undefined);
  assert.throws(() => action(b.id, 'waive', 'unrelated'), /prerequisite/);
  action(b.id, 'waive', a.id);
  const dispatch = pump(send);
  assert.throws(() => action(b.id, 'delete'), /unstarted/);
  await dispatch;
  assert.equal(overview().find(p => p.id === b.id).status, 'building');
  const c = ledger.change(plans => approval(plans, { ...draft, title: 'C', scopes:['c'] }, dependentSource.id, 'c'));
  action(c.id, 'delete');
  assert.equal(dependentSource.talosWaiting, true);
  assert.equal(dependentSource.talosLatest, b.id);
  assert.throws(() => ledger.change(plans => approval(plans, draft, source.id, draft.id)), /deleted/);
});
