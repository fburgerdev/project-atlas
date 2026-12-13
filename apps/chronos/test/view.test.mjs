import test from 'node:test';
import assert from 'node:assert/strict';
import { document } from '../lib/calendar.mjs';
import { dayEntries, hierarchy, kindOf, matches, tint, visibleDays, whenLabel } from '../public/view.js';
import { hm, ymd, parseYmd } from '../public/layout.js';

test('canonical calendar and Waiting For rows keep their distinct timing and precision', () => {
  const { entries } = document([
    '| When | What | Project | Type |', '| --- | --- | --- | --- |',
    '| by 09-12-2026 10:30 | File report | [[Moon]] | action |',
    '| from 09-12-2026 | Applications | | task |',
    '| 09-12-2026 to 10-12-2026 | Retreat | | commitment |',
    '| early 02-2027 | Book travel | | action |',
  ].join('\n'));
  const [chase] = document('## Project\n| Person | Waiting on | Chase by |\n|---|---|---|\n| A | Reply | 09-12-2026 |\n', true).entries;
  const [due, from, retreat, loose] = entries;
  const day = parseYmd('2026-12-09');
  const g = dayEntries([...entries, chase], day);
  assert.deepEqual(g.timed, []);
  assert.deepEqual(g.allDay, [retreat]);
  assert.deepEqual(new Set(g.tasks), new Set([due, from, chase]));
  assert.match(whenLabel(due), /^Due by /);
  assert.ok(whenLabel(due).endsWith(hm(new Date(due.start))));
  assert.match(whenLabel(from), /^From /);
  assert.equal(whenLabel(loose), 'early 02-2027');
  assert.equal(kindOf(chase), 'follow-up');
  assert.equal(kindOf({ id: 'legacy-local', readOnly: true, legacy: true, kind: 'action' }), 'task');
  assert.deepEqual(dayEntries(entries, parseYmd('2026-12-10')).allDay, [retreat]);
  assert.deepEqual(dayEntries(entries, parseYmd('2026-12-11')).allDay, []);
});

test('overnight commitments split at local midnight and deadlines stay on their start day', () => {
  const e = { id: 'e', kind: 'commitment', start: new Date(2026,11,9,23,30).toISOString(), end: new Date(2026,11,10,1).toISOString() };
  const task = { ...e, id: 't', kind: 'task' };
  const first = dayEntries([e,task], new Date(2026,11,9));
  assert.deepEqual(first.timed, [{ entry: e, from: 1410, to: 1440 }]);
  assert.deepEqual(first.tasks, [task]);
  const next = dayEntries([e,task], new Date(2026,11,10));
  assert.deepEqual(next.timed, [{ entry: e, from: 0, to: 60 }]);
  assert.deepEqual(next.tasks, []);
  assert.deepEqual(visibleDays(new Date(2027,0,1), 'week').map(ymd).slice(-2), ['2027-01-02','2027-01-03']);
});

test('filters intersect across trees, include all parents and respect missing or disabled lookups', () => {
  const athena = hierarchy({ enabled: true, nodes: [
    { id: 'area', title: 'Maths', type: 'area' },
    { id: 'project', title: 'Paper', parentId: 'area' },
    { id: 'task', title: 'Draft', parentId: 'project' },
  ]});
  const agora = hierarchy({ enabled: true, nodes: [
    { id: 'group', title: 'Group' }, { id: 'other', title: 'Other' },
    { id: 'person', title: 'Person', parentIds: ['group','other'] },
  ]});
  const e = { id: 'c', assignments: { athena: 'task', agora: ['person', 'missing'] } }, trees = { athena, agora };
  assert.ok(matches(e, trees, { athena: 'area', agora: 'other' }, false));
  assert.ok(matches(e, trees, { athena: 'project', agora: 'group' }, false));
  assert.equal(matches(e, trees, { athena: 'different', agora: 'other' }, true), false);
  assert.equal(matches({ ...e, id: 'chase-1' }, trees, {}, false), false);
  assert.ok(matches({ ...e, id: 'chase-1' }, trees, {}, true));
  assert.equal(tint(e, 'athena', trees), tint({ project: 'Paper' }, 'athena', trees));
  assert.ok(matches({ id: 'legacy', project: 'Paper' }, trees, { athena: 'area' }, false));
  assert.ok(matches(e, { athena, agora: hierarchy() }, { agora: 'old-filter' }, false));
  assert.equal(tint(e, 'agora', { athena, agora: hierarchy() }), null);
  const cyclic = hierarchy({ nodes: [{ id: 'a', parentId: 'b' },{ id: 'b', parentId: 'a' }] });
  assert.deepEqual([...cyclic.lineage('a')], ['a','b']);
});

test('annotated follow-up dates remain on the intended day without changing calendar events', () => {
  for (const label of ['09-12-2026\\*','09-12-2026*','09-12-2026 (note dated 08-12-2026)','2026-12-09 (estimate)']) {
    const [row] = document('| Person | Waiting on | Chase by |\n|---|---|---|\n| A | Reply | '+label+' |\n',true).entries;
    assert.equal(row.when,label);
    assert.equal(row.start,'2026-12-09');
    assert.equal(row.end,'2026-12-10');
    assert.equal(row.readOnly,true);
    assert.deepEqual(dayEntries([row],parseYmd(row.start)).tasks,[row]);
    assert.equal(document('| When | What |\n|---|---|\n| '+label+' | Other |\n').entries[0].start,'');
  }
  for (const label of ['31-02-2026*','09-12-2026 or 10-12-2026','maybe 09-12-2026']) {
    const [row] = document('| Person | Waiting on | Chase by |\n|---|---|---|\n| A | Reply | '+label+' |\n',true).entries;
    assert.equal(row.start,'');
  }
});
