// A round belongs to the waking period in which its current phase began.
export function sleepEndsRound(timer, sleep, now = Date.now()) {
  if (!sleep?.on || sleep.from === sleep.to || timer?.phase === 'off' || !timer?.until) return false;
  const date = new Date(now);
  const time = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
  if (sleep.from < sleep.to ? time >= sleep.from && time < sleep.to : time >= sleep.from || time < sleep.to) return true;
  const [hours, minutes] = sleep.from.split(':').map(Number);
  date.setHours(hours, minutes, 0, 0);
  if (date.getTime() > now) date.setDate(date.getDate() - 1);
  const duration = timer.phase === 'work' ? 25 : timer.long ? 60 : 5;
  return timer.until - duration * 60000 <= date.getTime();
}
