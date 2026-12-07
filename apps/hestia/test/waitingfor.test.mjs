// Waiting For rows Hermes found answered or asked: applied to the file as the vault keeps it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEvents } from '../server/waitingfor.js';

const FILE = [
  '# Waiting For',
  '',
  '# Waiting on a person',
  '',
  '## KStW',
  '',
  '| Person | Waiting on | Chase by |',
  '| --- | --- | --- |',
  '| [[Jan Matthes (Uniklinik Köln)]] | Reply to the 10-11-2026 mail: a 20-minute call | 20-11-2026 |',
  '| Lisa Post (Uni Köln) | Reply to the 02-12-2026 mail: billing | 12-12-2026\* |',
  '',
  '',
  '## Personal',
  '',
  '| Person | Waiting on | Chase by |',
  '|---|---|---|',
  '',
  '## Finances',
  '',
  '# Waiting on a trigger',
  '',
  '| Item | Trigger |',
  '|---|---|',
  '| Ask Max | the election is over |',
  '',
].join('\r\n');

test('an answered row goes, an edited one is found by person and start, a gone one is left', () => {
  const { text, results } = applyEvents(FILE, [
    { id: 'a', kind: 'answered', line: '| [[Jan Matthes (Uniklinik Köln)]] | Reply to the 10-11-2026 mail: a 20-minute call | 20-11-2026 |' },
    { id: 'b', kind: 'answered', line: '| Lisa Post (Uni Köln) | Reply to the 02-12-2026 mail: billing | 10-12-2026 |', person: 'Lisa Post (Uni Köln)', waitingOn: 'Reply to the 02-12-2026 mail: billing' },
    { id: 'c', kind: 'answered', line: '| Nobody | x | y |', person: 'Nobody', waitingOn: 'x' },
  ]);
  assert.deepEqual(results, { a: 'removed', b: 'removed', c: 'gone' });
  assert.ok(!text.includes('Jan Matthes'));
  assert.ok(!text.includes('Lisa Post'));
  assert.ok(text.includes('\r\n'), 'line endings kept');
  assert.ok(text.includes('| Ask Max |'), 'triggers untouched');
});

test('an asked row goes at the end of its section\'s table, once; a missing section is left to the brain update', () => {
  const ev = { id: 'x', kind: 'asked', section: 'KStW', person: '[[Olaf Kroll (ARGE)]]', waitingOn: 'Reply to the 07-12-2026 mail: a coffee | in Cologne', chaseBy: '17-12-2026\*' };
  const { text, results } = applyEvents(FILE, [ev, { ...ev, id: 'y' }, { ...ev, id: 'z', section: 'Nowhere', person: 'Someone else' }, { ...ev, id: 'f', section: 'Finances', person: 'Bank' }]);
  assert.deepEqual(results, { x: 'added', y: 'exists', z: 'no-section', f: 'added' });
  const lines = text.split('\r\n');
  const i = lines.indexOf('| [[Olaf Kroll (ARGE)]] | Reply to the 07-12-2026 mail: a coffee / in Cologne | 17-12-2026\* |');
  assert.ok(i > 0);
  assert.match(lines[i - 1], /^\| Lisa Post/);
  // A section without a table gets one.
  const f = lines.findIndex((l) => l.startsWith('| Bank |'));
  assert.equal(lines[f - 1], '|---|---|---|');
  assert.ok(f < lines.indexOf('# Waiting on a trigger'));
  // The empty Personal table gets its first row right under the separator.
  const p = applyEvents(FILE, [{ ...ev, id: 'p', section: 'Personal', person: 'Mum' }]).text.split('\r\n');
  const m = p.findIndex((l) => l.startsWith('| Mum |'));
  assert.equal(p[m - 1], '|---|---|---|');
  assert.equal(p[m - 4], '## Personal');
});
