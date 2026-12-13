import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { renderDataHomeEcho } from '../lib/echo-run.mjs';
import { publishEcho } from '../../atlas/echo-publish.mjs';

test('a standalone Echo checkout connects current work to a lesson and its original evidence', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'echo-continuity-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const data = path.join(root, 'data');
  const remote = path.join(root, 'echo.git');
  const checkout = path.join(root, 'reader');
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '--bare', '-b', 'main', remote);
  async function put(name, value) {
    const file = path.join(data, 'apps', name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  }

  // Knowledge maintenance has already revised the note and recorded the approved lesson.
  // This checks what survives publication, independently of any model or running app.
  await put('mnemo/Core/Projects/Pilot.md',
    'Current decision: run a small pilot. See [[Capacity check]] and [[Work/Pilot/Invite reviewers]].');
  await put('mnemo/Core/Learnings/Capacity check.md',
    'Check volunteer capacity before committing to a date. [[Threads/decision|Evidence]]');
  await put('mnemo/Threads/Planning discussion.md',
    'Thread: decision\n\nWe dropped the public launch because we had only two volunteers.');
  await put('athena/workflows/demo.json', { types: { project: { parents: [] }, task: { parents: ['project'] } } });
  await put('athena/trees/demo.json', { nodes: [
    { id: 'p', type: 'project', title: 'Pilot' },
    { id: 't', parent: 'p', type: 'task', title: 'Invite reviewers', state: 'active' },
  ] });
  await publishEcho(output => renderDataHomeEcho(data, output), { remote });
  git('clone', '--no-local', remote, checkout);
  await fs.rm(data, { recursive: true });
  await fs.rm(remote, { recursive: true });

  const read = file => fs.readFile(path.join(checkout, file), 'utf8');
  function follow(from, markdown, label) {
    const target = [...markdown.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].find(m => m[1] === label)?.[2];
    assert.ok(target, 'Missing link to ' + label);
    const file = path.posix.join(path.posix.dirname(from), decodeURIComponent(target));
    assert.ok(!file.startsWith('../') && !path.posix.isAbsolute(file));
    return file;
  }
  const guide = await read('README.md');
  assert.match(guide, /without Atlas/);
  assert.match(guide, /sources may be older or incomplete/);
  assert.doesNotMatch(guide, /\[Messages\]/);
  for (const label of ['Knowledge', 'Threads', 'Communication/Contacts', 'Productivity']) {
    await fs.access(path.join(checkout, follow('README.md', guide, label)));
  }
  const core = follow('README.md', guide, 'Knowledge');
  const project = path.posix.join(core, 'Projects/Pilot.md');
  const note = await read(project);
  assert.match(note, /Current decision: run a small pilot/);
  const lesson = follow(project, note, 'Capacity check');
  const text = await read(lesson);
  assert.match(text, /Check volunteer capacity/);
  assert.match(await read(follow(lesson, text, 'Evidence')), /only two volunteers/);
  const action = follow(project, note, 'Work/Pilot/Invite reviewers');
  assert.match(await read(action), /Invite reviewers[\s\S]*active/);
});
