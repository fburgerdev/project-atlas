import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVault, fold, terms, parseFields, parseProjectsIndex } from '../lib/vault.mjs';

function makeVault(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mnemo-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const FILES = {
  'AGENTS.md': '# Agents\nRead [[Instructions]].',
  'Agent/Instructions.md': '# Instructions\nThe rules.',
  'Core/Projects/Projects Index.md': '# Projects\n\n## KStW\n\n- [[Mensa Stalls]]\n\n## Project Atlas\n\n- [[Video GTD]]\n',
  'Core/Projects/Mensa Stalls.md': 'Status: active\nLeft off: 05-12-2026: concept paper drafted.\n\n## State\n\n- Stalls at the Mensa with [[Jörg Müller]].\n',
  'Core/Areas/KStW.md': 'goal: plant-based Mensa food\n\n## State\n\n- See [[Mensa Stalls]].\n',
  'Core/People/Jörg Müller.md': 'Last contacted: 01-12-2026\nStatus: your move\n\n- Head of catering, Kölner Studierendenwerk.\n',
  'Archive/Projects/Mensa Stalls.md': 'Status: done\n\n- An old note of the same name.\n',
  'Threads/2026-12-01 Stalls one.md': '# Stalls one\n\nThread: aaa111\nProject: [[Mensa Stalls]]\nLast message: 01-12-2026 10:00\n\nFlorian: Schöne Grüße an Jörg.\n',
  'Threads/2026-12-05 Stalls two.md': '# Stalls two\n\nThread: bbb222\nProject: Mensa Stalls\nLast message: 05-12-2026 09:30\n\nFlorian: the concept paper.\n',
  'Files/2026-10-05 Roadmap.pdf': 'not markdown',
  '.git/HEAD': 'ref: refs/heads/main\n',
};

test('fold and terms', () => {
  assert.equal(fold('Schöne Grüße'), 'schone grusse');
  assert.deepEqual(terms('mensa "concept paper"  Jörg'), ['mensa', 'concept paper', 'jorg']);
});

test('field lines stop at the first heading', () => {
  assert.deepEqual(parseFields('Status: active\nLeft off: x: y\n\n## State\nStatus: not this'), { Status: 'active', 'Left off': 'x: y' });
});

test('projects index maps projects to areas', () => {
  const m = parseProjectsIndex(FILES['Core/Projects/Projects Index.md']);
  assert.equal(m.get('Mensa Stalls'), 'KStW');
  assert.equal(m.get('Video GTD'), 'Project Atlas');
});

test('reads only Markdown, skips .git, knows the layers', () => {
  const v = createVault(makeVault(FILES));
  const s = v.stats();
  assert.equal(s.notes, 9);
  assert.equal(s.layers.Core, 4);
  assert.equal(s.layers.Threads, 2);
  assert.equal(s.layers['(root)'], 1);
});

test('wikilinks resolve like Obsidian: Core wins, threads by id, never by title', () => {
  const v = createVault(makeVault(FILES));
  assert.equal(v.resolve('Mensa Stalls'), 'Core/Projects/Mensa Stalls.md');
  assert.equal(v.resolve('Archive/Projects/Mensa Stalls'), 'Archive/Projects/Mensa Stalls.md');
  assert.equal(v.resolve('Threads/bbb222'), 'Threads/2026-12-05 Stalls two.md');
  assert.equal(v.resolve('Stalls two'), null);
  assert.equal(v.resolve('jorg muller'), 'Core/People/Jörg Müller.md');
  assert.equal(v.resolve('../etc/passwd'), null);
});

test('a note comes with its fields and resolved links', () => {
  const v = createVault(makeVault(FILES));
  const n = v.note('Mensa Stalls');
  assert.equal(n.path, 'Core/Projects/Mensa Stalls.md');
  assert.equal(n.fields.Status, 'active');
  assert.deepEqual(n.links.map((l) => l.path), ['Core/People/Jörg Müller.md']);
  assert.equal(v.note('nothing'), null);
});

test('search: every term must occur, accents folded, Core first, layers filter', () => {
  const v = createVault(makeVault(FILES));
  const r = v.search('mensa stalls');
  assert.equal(r[0].path, 'Core/Projects/Mensa Stalls.md');
  assert.ok(r.some((h) => h.layer === 'Threads'));
  assert.deepEqual(v.search('schone grusse').map((h) => h.path), ['Threads/2026-12-01 Stalls one.md']);
  assert.equal(v.search('mensa banana').length, 0);
  assert.ok(v.search('mensa', { layers: ['Archive'] }).every((h) => h.layer === 'Archive'));
  assert.match(v.search('"concept paper"')[0].snippet.text, /concept paper/);
});

test('backlinks', () => {
  const v = createVault(makeVault(FILES));
  const b = v.backlinks('Mensa Stalls');
  assert.deepEqual(b.backlinks.map((x) => x.path).sort(), ['Core/Areas/KStW.md', 'Core/Projects/Projects Index.md', 'Threads/2026-12-01 Stalls one.md']);
});

test('context: note, Left off, area and the last other thread', () => {
  const v = createVault(makeVault(FILES));
  const c = v.context('Mensa Stalls');
  assert.equal(c.note.path, 'Core/Projects/Mensa Stalls.md');
  assert.equal(c.note.leftOff, '05-12-2026: concept paper drafted.');
  assert.deepEqual(c.area, { name: 'KStW', path: 'Core/Areas/KStW.md' });
  assert.equal(c.lastThread.id, 'bbb222');
  assert.equal(v.context('Mensa Stalls', { except: 'bbb222' }).lastThread.id, 'aaa111');
});

test('refresh picks up new, changed and deleted notes', () => {
  let t = 0;
  const dir = makeVault(FILES);
  const v = createVault(dir, { now: () => t });
  fs.writeFileSync(path.join(dir, 'Core/People/Neu.md'), 'Last contacted: 07-12-2026\n- avocado');
  fs.rmSync(path.join(dir, 'Archive/Projects/Mensa Stalls.md'));
  assert.equal(v.search('avocado').length, 0); // still trusted
  t = 10_000;
  assert.equal(v.search('avocado')[0].path, 'Core/People/Neu.md');
  assert.deepEqual(v.list('Archive'), []);
});
