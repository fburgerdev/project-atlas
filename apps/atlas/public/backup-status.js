// Plain text for the dashboard header. The caller escapes it for HTML.
export function backupStatus(home, formatTime = iso => new Date(iso).toLocaleString()) {
  const saved = home?.lastPush ? 'Last successful push ' + formatTime(home.lastPush) : 'No successful push recorded';
  return home?.error ? saved + ' · ' + home.error : saved;
}
