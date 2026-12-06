// Pure helpers shared by the page and the tests: dates in local time, and laying out overlapping entries.

export const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDaysLocal = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

// Monday of the week that holds d.
export function weekStart(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

// A local date and time as ISO with this machine's offset: "2026-12-08T10:00:00+01:00".
export function isoLocal(date, time) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = (time || '00:00').split(':').map(Number);
  const t = new Date(y, m - 1, d, hh, mm);
  const off = -t.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${ymd(t)}T${hm(t)}:00${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

// The part of a timed entry that falls on one day, in minutes from midnight, or null.
export function dayPiece(entry, day) {
  const d0 = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const d1 = addDaysLocal(new Date(d0), 1).getTime();
  const s = new Date(entry.start).getTime(), e = new Date(entry.end).getTime();
  if (e <= d0 || s >= d1) return null;
  return { from: (Math.max(s, d0) - d0) / 60000, to: (Math.min(e, d1) - d0) / 60000 };
}

// Side-by-side columns for overlapping pieces: each item gets col and cols (how many share its cluster).
export function columns(items) {
  const sorted = [...items].sort((a, b) => a.from - b.from || b.to - a.to);
  const out = [];
  let cluster = [], end = -1;
  const flush = () => {
    const cols = [];
    for (const it of cluster) {
      let c = cols.findIndex((last) => last <= it.from);
      if (c < 0) { c = cols.length; cols.push(0); }
      cols[c] = it.to;
      it.col = c;
    }
    for (const it of cluster) it.cols = cols.length;
    out.push(...cluster);
    cluster = [];
  };
  for (const it of sorted) {
    if (cluster.length && it.from >= end) { flush(); end = -1; }
    cluster.push(it);
    end = Math.max(end, it.to);
  }
  if (cluster.length) flush();
  return out;
}
