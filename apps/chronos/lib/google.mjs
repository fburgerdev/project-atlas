import { accessToken, connection } from './atlas-connect.mjs';
import { fromGoogle, addDays } from './model.mjs';
export const synced = ['title', 'schedule', 'location', 'notes'];
export function projection(e) {
  if (!e) return null;
  return {
    title: e.title,
    schedule: { start: e.start, end: e.end, allDay: e.allDay },
    location: e.location || '',
    notes: e.notes || '',
  };
}
export function equivalent(key, a, b) {
  if (key === 'schedule' && a && b && !a.allDay && !b.allDay)
    return Date.parse(a.start) === Date.parse(b.start) && Date.parse(a.end) === Date.parse(b.end);
  return JSON.stringify(a) === JSON.stringify(b);
}
export function googleProvider(fetchFn = fetch, token = () => accessToken('google')) {
  const base = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
  async function call(suffix = '', method = 'GET', body, etag) {
    const res = await fetchFn(base + suffix, {
      method,
      signal: AbortSignal.timeout(30000),
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + (await token()),
        'Content-Type': 'application/json',
        ...(etag && { 'If-Match': etag }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (!res.ok)
      throw Object.assign(new Error('Google Calendar returned ' + res.status), { status: res.status });
    return res.status === 204 ? null : res.json();
  }
  function record(ev) {
    const e = fromGoogle(ev);
    if (!e && ev.status !== 'cancelled') throw new Error('Incomplete Google event');
    if (e)
      Object.assign(e, {
        kind: 'commitment',
        meet:
          ev.hangoutLink ||
          ev.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri ||
          '',
        link: ev.htmlLink || '',
      });
    return {
      id: ev.id,
      etag: ev.etag,
      entry: e,
      cancelled: ev.status === 'cancelled',
      recurring: !!ev.recurringEventId,
    };
  }
  return {
    connected: () => !!connection('google'),
    account: () => {
      const c = connection('google');
      return c?.email || c?.id;
    },
    async list() {
      const today = new Date().toISOString().slice(0, 10),
        records = [];
      const q = new URLSearchParams({
        singleEvents: 'true',
        maxResults: '2500',
        timeMin: addDays(today, -183) + 'T00:00:00Z',
        timeMax: addDays(today, 548) + 'T00:00:00Z',
      });
      do {
        const page = await call('?' + q);
        records.push(...page.items.map(record));
        if (!page.nextPageToken) break;
        q.set('pageToken', page.nextPageToken);
      } while (true);
      return records;
    },
    async get(id) {
      try {
        return record(await call('/' + encodeURIComponent(id)));
      } catch (e) {
        if ([410, 404].includes(e.status)) return null;
        throw e;
      }
    },
    async write(id, patch, etag, create = false, request = {}) {
      if (!create && !etag && !request.outbound) throw new Error('Missing Google etag');
      const target = '/' + encodeURIComponent(id);
      if (!patch) return call(target, 'DELETE', null, etag);
      const body = create ? { id, colorId: '6' } : {};
      for (const [key, value] of Object.entries(patch)) {
        if (key==='recurrence') body.recurrence=value;
        else if (key==='tentative') {
          body.status=value?'tentative':'confirmed';
          body.transparency=value?'transparent':'opaque';
        } else if (key === 'schedule') {
          const field = value.allDay ? 'date' : 'dateTime';
          body.start = { [field]: value.start };
          body.end = { [field]: value.end };
          if (!value.allDay && patch.recurrence?.length) body.start.timeZone=body.end.timeZone='Europe/Berlin';
        } else body[{ title: 'summary', location: 'location', notes: 'description' }[key]] = value;
      }
      const query = new URLSearchParams();
      if (create && request?.guests?.length) {
        body.attendees = request.guests.map((email) => ({ email }));
        query.set('sendUpdates', 'all');
      }
      if (create && request?.meet) {
        body.conferenceData = {
          createRequest: { requestId: id, conferenceSolutionKey: { type: 'hangoutsMeet' } },
        };
        query.set('conferenceDataVersion', '1');
      }
      return call(
        (create ? '' : target) + (query.size ? '?' + query : ''),
        create ? 'POST' : 'PATCH',
        body,
        etag,
      );
    },
  };
}
