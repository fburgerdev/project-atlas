import { test } from 'node:test';
import assert from 'node:assert/strict';
import { googleProvider } from '../lib/google.mjs';

test('Google transport paginates, patches only the changed field and conditions deletes on etag', async () => {
  const calls = [];
  const provider = googleProvider(
    async (url, init) => {
      calls.push({ url, init });
      if (init.method === 'GET')
        return Response.json(
          url.includes('pageToken=next')
            ? { items: [] }
            : {
                items: [
                  {
                    id: 'one',
                    etag: 'v1',
                    summary: 'Meeting',
                    start: { date: '2026-12-09' },
                    end: { date: '2026-12-10' },
                  },
                ],
                nextPageToken: 'next',
              },
        );
      if (init.method === 'DELETE') return new Response(null, { status: 204 });
      return Response.json({});
    },
    async () => 'fixture-token',
  );
  assert.equal((await provider.list())[0].id, 'one');
  await provider.write('one', { title: 'Renamed' }, '"123"');
  assert.deepEqual(JSON.parse(calls[2].init.body), { summary: 'Renamed' });
  assert.equal(calls[2].init.headers['If-Match'], '"123"');
  await provider.write('one', null, '"124"');
  assert.equal(calls[3].init.headers['If-Match'], '"124"');
  await provider.write(
    'stable',
    { title: 'New', schedule: { allDay: true, start: '2026-12-09', end: '2026-12-10' } },
    null,
    true,
    { guests: ['test@example.org'], meet: true },
  );
  assert.equal(JSON.parse(calls[4].init.body).id, 'stable');
  assert.match(calls[4].url, /sendUpdates=all/);
});
