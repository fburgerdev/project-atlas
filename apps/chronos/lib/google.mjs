// Reading Florian's Google Calendar once, to bring its entries into Chronos. Chronos never writes to Google here.
import { accessToken } from './atlas-connect.mjs';
import { fromGoogle } from './model.mjs';

// Every event of the primary calendar between from and to (ISO), recurring ones expanded into single entries.
export async function fetchGoogle({ from, to, token = null, fetchFn = fetch } = {}) {
  const tok = token || (await accessToken('google'));
  const items = [];
  let pageToken = '';
  do {
    const q = new URLSearchParams({ singleEvents: 'true', orderBy: 'startTime', maxResults: '2500', timeMin: from, timeMax: to, ...(pageToken ? { pageToken } : {}) });
    const res = await fetchFn(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`, { headers: { Authorization: `Bearer ${tok}` } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Google Calendar answered ${res.status}: ${data.error?.message || 'no details'}`);
    for (const ev of data.items || []) { const e = fromGoogle(ev); if (e) items.push(e); }
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return items;
}
