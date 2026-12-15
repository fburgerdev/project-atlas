import * as hermes from './hermes.js';
import * as handoff from './handoff.js';
import * as gtd from './gtd.js';
import * as chronos from './chronos.js';
import * as events from './events.js';
import * as ktesios from './ktesios.js';
import { inbox } from './suggestions.js';
import { collectConflicts, reportRejected } from './calendarconflicts.js';

async function updateDaedalus(config) {
  const atlas = process.env.ATLAS_URL || config.atlas?.url || config.atlasUrl || 'http://127.0.0.1:4700';
  let base = process.env.DAEDALUS_URL || 'http://127.0.0.1:4750/';
  if (!process.env.DAEDALUS_URL && atlas !== 'off') {
    const lookup = await fetch(new URL('/api/discovery/deadalus', atlas), {
      redirect:'error', signal:AbortSignal.timeout(3000),
    }).catch(() => null);
    if (lookup?.ok) base = (await lookup.json()).url;
  }
  const response = await fetch(new URL('api/refresh', base.replace(/\/?$/, '/')), {
    method:'POST', headers:{ 'Content-Type':'application/json', 'X-Atlas-Client':'hestia' },
    body:'{}', redirect:'error', signal:AbortSignal.timeout(150000),
  });
  if (!response.ok || !(await response.json()).ok) throw Error('Daedalus could not review Echo.');
}

export function updateOperations(config, emit) {
  return {
    hermes: async () => {
      const { warnings = [] } = await hermes.sync();
      const tasks = [
        [hermes.otherFeedsEnabled(), handoff.pollManagedFeeds, 'Reply threads could not all be checked.'],
        [hermes.mailViaHermes(), () => inbox.refresh('contacts'), 'Contact suggestions could not be checked.'],
      ];
      for (const [enabled, run, warning] of tasks) {
        if (enabled) await run().catch(() => warnings.push(warning));
      }
      return warnings;
    },
    athena: async () => {
      const { revision, warnings } = await gtd.update();
      emit('projects', { revision });
      return warnings;
    },
    chronos: async () => {
      await chronos.discover(config);
      if (!chronos.enabled()) throw Error('Chronos is unavailable in this workspace.');
      await chronos.drain(reportRejected);
      let result;
      try { result = await chronos.refresh(); }
      finally { await collectConflicts(); }
      await events.syncCalendarThreads();
      await inbox.refresh('calendar');
      return [
        result.error,
        result.pending ? `${result.pending} calendar changes still await Google delivery.` : '',
        chronos.hasQueued() ? 'Some calendar changes still await Chronos.' : '',
        result.sources?.athena?.error ? 'Chronos could not check Athena’s calendar.' : '',
      ].filter(Boolean);
    },
    ktesios: async () => {
      const { deferred, warning } = await ktesios.scan(config);
      return [warning, deferred ? `${deferred} file transfers were deferred.` : ''].filter(Boolean);
    },
    deadalus: async () => { await updateDaedalus(config); },
  };
}

// Keep one run per app on the Hestia owner. Browser reconnects only read status.
export function appUpdates(operations, { mayRun, publish }) {
  const states = {};
  const active = new Map();
  function set(app, state) {
    states[app] = state;
    publish(states);
  }
  function start(app) {
    if (!Object.hasOwn(operations, app)) return { code:404, error:'Unknown app update.' };
    if (active.has(app)) return { code:202 };
    if (!mayRun()) return { code:409, error:'Hestia is busy moving or updating. Try again when it is ready.' };
    const run = Promise.resolve().then(operations[app]).then(
      warnings => set(app, { status:warnings?.length ? 'partial' : 'done', warnings, at:Date.now() }),
      error => set(app, { status:'failed', error:error.message, at:Date.now() }),
    ).finally(() => active.delete(app));
    active.set(app, run);
    set(app, { status:'running' });
    return { code:202 };
  }
  return { start, states, running:() => [...active.keys()] };
}
