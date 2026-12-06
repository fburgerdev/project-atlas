import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalise, fromGoogle, parseProjectsIndex, validDate } from '../lib/model.mjs';
import { columns, weekStart, ymd, isoLocal } from '../public/layout.js';

test('normalise fills defaults and rejects bad entries', () => {
  const e = normalise({ title: ' A ', start: '2026-12-08T10:00:00+01:00' });
  assert.equal(e.title, 'A');
  assert.equal(new Date(e.end) - new Date(e.start), 3600_000);
  assert.equal(e.kind, 'landscape');
  assert.equal(normalise({ title: 'd', allDay: true, start: '2026-12-08' }).end, '2026-12-09');
  assert.throws(() => normalise({ title: 'x', start: '2026-12-08T10:00:00Z', end: '2026-12-08T09:00:00Z' }), /after the start/);
  assert.throws(() => normalise({ title: 'x', allDay: true, start: '2026-02-30' }), /start date/);
  assert.throws(() => normalise({ title: 'x', start: '2026-12-08T10:00:00Z', guests: ['nope'] }), /mail address/);
  assert.equal(validDate('2026-12-31'), true);
});

test('fromGoogle maps timed and all-day events and drops cancelled ones', () => {
  assert.equal(fromGoogle({ status: 'cancelled', id: 'x' }), null);
  const t = fromGoogle({ id: 'g', summary: 'Call', start: { dateTime: '2026-12-08T10:00:00+01:00' }, end: { dateTime: '2026-12-08T11:00:00+01:00' }, attendees: [{ email: 'me@x.de', self: true }, { email: 'a@b.de' }] });
  assert.deepEqual([t.allDay, t.guests, t.source], [false, ['a@b.de'], { google: 'g' }]);
  const d = fromGoogle({ id: 'h', start: { date: '2026-12-24' }, end: { date: '2026-12-25' } });
  assert.deepEqual([d.allDay, d.title, d.start], [true, '(no title)', '2026-12-24']);
});

test('parseProjectsIndex reads areas and their projects', () => {
  const md = '## [[KStW]]\n\n- [[StuPa Motion UzK]] — a\n- **[delegated]** [[Website PBU Cologne]] — b\n\n## [[Maths]]\n\n- [[Game Theory Paper]] — c\n\n## No area\n\n- [[Loose]] — d\n';
  assert.deepEqual(parseProjectsIndex(md).map((p) => `${p.kind}:${p.name}:${p.area}`), [
    'area:KStW:', 'project:StuPa Motion UzK:KStW', 'project:Website PBU Cologne:KStW', 'area:Maths:', 'project:Game Theory Paper:Maths', 'project:Loose:',
  ]);
});

test('layout: overlapping entries share the width, separate ones do not', () => {
  const out = columns([{ from: 60, to: 120, n: 'a' }, { from: 90, to: 150, n: 'b' }, { from: 200, to: 230, n: 'c' }]);
  const by = Object.fromEntries(out.map((x) => [x.n, `${x.col}/${x.cols}`]));
  assert.deepEqual(by, { a: '0/2', b: '1/2', c: '0/1' });
});

test('layout: weeks start on Monday, local ISO keeps the clock time', () => {
  assert.equal(ymd(weekStart(new Date(2026, 11, 6))), '2026-11-30'); // a Sunday
  assert.equal(ymd(weekStart(new Date(2026, 11, 7))), '2026-12-07');
  assert.match(isoLocal('2026-12-08', '10:30'), /^2026-12-08T10:30:00[+-]\d{2}:\d{2}$/);
});
