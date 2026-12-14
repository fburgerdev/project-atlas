import { test } from 'node:test';
import assert from 'node:assert/strict';
import { googleProvider } from '../lib/google.mjs';

test('Google transport only publishes, conditions edits on etags and sends explicitly requested invitations', async () => {
  const calls = [];
  const provider = googleProvider(
    async (url, init) => {
      calls.push({ url, init });
      if (init.method === 'DELETE') return new Response(null, { status: 204 });
      return Response.json({});
    },
    async () => 'fixture-token',
  );
  assert.equal(provider.list, undefined);
  assert.equal(provider.get, undefined);
  await assert.rejects(provider.write('one',null), /etag/);
  await provider.write('one', { title: 'Renamed' }, '"123"');
  assert.deepEqual(JSON.parse(calls[0].init.body), { summary: 'Renamed' });
  assert.equal(calls[0].init.headers['If-Match'], '"123"');
  await provider.write('one', null, '"124"');
  assert.equal(calls[1].init.headers['If-Match'], '"124"');
  await provider.write(
    'stable',
    { title: 'New', tentative: true, schedule: { allDay: true, start: '2026-12-09', end: '2026-12-10' } },
    null,
    true,
    { guests: ['test@example.org'], meet: true },
  );
  assert.equal(JSON.parse(calls[2].init.body).id, 'stable');
  const body = JSON.parse(calls[2].init.body);
  assert.equal(body.status,'tentative');
  assert.equal(body.transparency,'transparent');
  assert.deepEqual(body.attendees,[{email:'test@example.org'}]);
  assert.equal(body.conferenceData.createRequest.requestId,'stable');
  assert.deepEqual(calls.map(c=>c.init.method), ['PATCH','DELETE','POST']);
  assert.match(calls[2].url, /sendUpdates=all/);
});
