import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { publishEcho } from '../../atlas/echo-publish.mjs';
import { readEchoChanges } from '../../atlas/echo-diff.mjs';
import { renderDataHomeEcho } from '../../mnemo/lib/echo-run.mjs';
import { echoClient } from '../../athena/lib/echo-client.mjs';
import { gtdOwner } from '../../athena/lib/gtd-owner.mjs';
import { dataChildren } from '../../athena/lib/inspector.mjs';
import { treeStore } from '../../athena/lib/tree.mjs';

test('Athena catches up from a saved Hestia instruction after downtime and exposes the decision once', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'hestia-catch-up-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.APP_AI_DATA = path.join(root, 'apps/hestia');
  const { loadConfig } = await import('../server/config.js');
  loadConfig();
  const store = await import('../server/store.js');
  const { committedRecords } = await import('../server/echo.js');
  const core = path.join(root, 'apps/mnemo/Core');
  await mkdir(core, { recursive: true });
  const remote = path.join(root, 'echo.git');
  const cacheDir = path.join(root, 'cache.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const publish = () => publishEcho(output => renderDataHomeEcho(root, output,
    async () => ({ records: committedRecords() })), { cacheDir, remote });

  const text = 'I have decided to start Pilot. Add it as a new project.';
  const assessed = [];
  let interrupted = true;
  function startAthena() {
    const trees = treeStore(path.join(root, 'trees'));
    const client = echoClient({
      get: async (_, route) => readEchoChanges(cacheDir, new URL(route, 'http://fixture')),
      model: async (_, { record }) => {
        if (interrupted) throw new Error('Assessment unavailable');
        assessed.push([record.author, record.text]);
        return { outcome: 'apply', reason: 'Explicit project request',
          commands: [{ op: 'add', type: 'project', title: 'Pilot' }] };
      },
    });
    const owner = gtdOwner({ trees, ...client, importGraph: async () => ({ nodes: [] }) });
    return { trees, owner };
  }

  // Establish the import boundary before the outage. No direct tree write occurred.
  const baseline = await publish();
  await startAthena().owner.ready();
  const chat = store.createThread({ title: 'Projects' });
  store.appendMessage(chat.id, { role: 'user', text });
  store.appendMessage(chat.id, { role: 'assistant', parts: [{ type: 'text', text: 'I could not reach Athena.' }] });
  const saved = await publish();
  const failed = startAthena();
  await assert.rejects(failed.owner.round(), /Assessment unavailable/);
  assert.equal(failed.trees.read('gtd').echo.cursor, baseline.sha);
  assert.deepEqual(failed.trees.read('gtd').nodes, []);

  // A later knowledge note must not authorize the same action a second time.
  await writeFile(path.join(core, 'Pilot.md'), text);
  const latest = await publish();
  assert.notEqual(latest.sha, saved.sha);
  interrupted = false;
  const { trees, owner } = startAthena();
  await owner.round();
  await owner.round();
  await startAthena().owner.round();
  const tree = trees.read('gtd');
  assert.equal(tree.echo.cursor, latest.sha);
  assert.deepEqual(assessed, [['user', text]]);
  assert.deepEqual(tree.nodes.map(n => [n.type, n.title]), [['project', 'Pilot']]);
  assert.equal(owner.work().requests[0].firstActionFor, tree.nodes[0].id);
  const [decision] = Object.values(tree.echo.evidence);
  assert.equal(decision.record.threadId, chat.id);
  assert.deepEqual(decision.affected, [tree.nodes[0].id]);
  const entries = dataChildren(trees, owner, 'evidence');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].title, 'hestia · Applied · Pilot');
  const details = () => dataChildren(trees, owner, entries[0].id).map(child => child.title);
  assert.deepEqual(details(), ['Explicit project request', 'Now · Pilot (project, paused)']);
  const id = tree.nodes[0].id;
  const renamed = trees.apply('gtd', { op: 'rename', id, revision: tree.revision, title: 'Revised' });
  assert.equal(details()[1], 'Now · Revised (project, paused)');
  trees.apply('gtd', { op: 'remove', id, revision: renamed.revision });
  assert.deepEqual(details(), ['Explicit project request', 'Items no longer in the tree · 1']);
});
