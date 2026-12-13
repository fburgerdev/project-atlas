import fs from 'node:fs';
import path from 'node:path';

export const consumers = {
  athena: { minutes: 3, sources: ['hestia','hermes','gmail','outlook','whatsapp'] },
  chronos: { minutes: 5, sources: ['hestia'] },
  hermes: { minutes: 10, sources: ['hestia'] },
  agora: { minutes: 0, sources: [] },
  deadalus: { minutes: 15, sources: ['hestia'] },
  ktesios: { minutes: 10, sources: ['hestia'] },
  mnemo: { minutes: 60, sources: ['hestia','hermes','athena','chronos','deadalus','ktesios'] }
};

// One owner process per app. Persist the attempt before starting expensive work.
// A failed pass retains the last committed revision, including across restart.
export function consumer(app, directory, run, now = Date.now) {
  const { minutes, sources } = consumers[app];
  const interval = Number(process.env[app.toUpperCase() + '_INTERVAL_MINUTES'] ?? minutes);
  if (!Number.isFinite(interval) || interval < 0) throw Error('Invalid interval for ' + app);
  const file = path.join(directory, 'consumer.json');
  function save(state) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  }
  let pending;
  async function tick(manual = false) {
    if (pending) return pending;
    const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {};
    const started = now();
    if (!manual && (!minutes || !interval || started < state.started + interval * 60000)) return;
    save({ ...state, started });
    pending = Promise.resolve().then(() => run(state.revision, sources)).then(revision => {
      save({ started, revision: revision ?? state.revision });
      return revision;
    }).finally(() => { pending = undefined; });
    return pending;
  }
  return tick;
}

export function followEcho(app, directory, apply, { replay = false, finish, remove } = {}) {
  const atlas = process.env.ATLAS_URL || 'http://127.0.0.1:' + (process.env.ATLAS_PORT || 4700);
  // Draining a large diff can take longer than a deployment. Stop reads,
  // let an active write settle, and retry incomplete passes from the last
  // committed revision. Never return a partial revision to consumer().
  const stop = new AbortController();
  async function get(route) {
    stop.signal.throwIfAborted();
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(30000)]);
    const response = await fetch(new URL('/api/echo/' + route,atlas), {redirect:'error',signal});
    if (!response.ok) throw Error('Echo HTTP ' + response.status);
    return response.json();
  }
  const tick = consumer(app,directory,async (from,sources) => {
    const {revision} = await get('revision');
    if (!revision) throw Error('Echo has no published revision');
    if (revision === from || (!from && !replay)) return revision;
    let cursor = 0;
    do {
      const query = new URLSearchParams({to:revision,cursor});
      if (from) query.set('from',from);
      const page = await get('diff?' + query);
      if (page.to !== revision || page.from !== (from || null)) throw Error('Echo revision changed');
      for (const {record,op} of page.changes) {
        stop.signal.throwIfAborted();
        if (!sources.includes(record.source)) continue;
        if (op === 'delete') await remove?.(record);
        else await apply(record);
      }
      if (page.nextCursor != null && !(page.nextCursor > cursor)) throw Error('Invalid continuation');
      cursor = page.nextCursor;
    } while (cursor != null);
    await finish?.();
    return revision;
  });
  let running;
  const poll = () => running = tick().catch(error => {
    if (error !== stop.signal.reason) console.warn(app + ' consumer:',error.message);
  });
  if (atlas !== 'off') {
    poll();
    const timer = setInterval(poll,30000).unref();
    return () => { clearInterval(timer); stop.abort(); return running; };
  }
  return () => {};
}
