import { getKv, setKv } from './db.js';
import * as queue from './queue.js';
import { setLiked } from './library.js';

const key = 'player_sync';
const track = /^spotify:(track|episode):[a-zA-Z0-9]+$/;
const validId = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x);
function validate(op, host) {
  if (!Number.isSafeInteger(op.seq) || op.seq < 1) throw Error('Invalid sequence');
  if (op.queue) {
    if (op.queue === 'add' && track.test(op.item?.uri)) return;
    if (op.queue === 'clear' || (['top','remove'].includes(op.queue) && Number.isSafeInteger(op.id))) return;
    throw Error('Invalid queue change');
  }
  if (op.like) {
    if (track.test(op.like) && typeof op.liked === 'boolean') return;
    throw Error('Invalid like');
  }
  if (!['host','local','active'].includes(op.role)) throw Error('Invalid output');
  if (op.role === 'host' && (op.host !== host.id || op.receiver !== host.receiver)) throw Error('Lyra moved. Select the output again.');
  if (op.skip && !['next','previous'].includes(op.skip)) throw Error('Invalid skip');
  if (op.volume != null && (!Number.isInteger(op.volume) || op.volume < 0 || op.volume > 100 || op.role !== 'host')) throw Error('Invalid volume');
  if (op.seek != null && (!Number.isSafeInteger(op.seek) || op.seek < 0)) throw Error('Invalid position');
  for (const k of ['playing','shuffle','android']) if (op[k] != null && typeof op[k] !== 'boolean') throw Error('Invalid player change');
  for (const body of [op.body, op.fallback]) {
    if (!body) continue;
    if (body.context_uri ? !/^spotify:(playlist|album|show|user):[a-zA-Z0-9:._-]+$/.test(body.context_uri)
      : !Array.isArray(body.uris) || !body.uris.length || !body.uris.every(u => track.test(u))) throw Error('Invalid selection');
  }
}

// SQLite holds the latest outstanding fields, never a sequence of Spotify commands.
// Requests can overtake each other. Every POST includes the unacknowledged prefix.
export function synchronizer({db, host, api, prepare, jobs, kick, clock = Date.now}) {
  let state = getKv(db, key) || { seen:{}, likes:{}, rev:0 };
  let timer, running = false, failures = 0, cooldown = 0;
  const save = () => setKv(db, key, state);
  const busy = () => !!state.want || !!Object.keys(state.likes).length;
  function status(client) {
    return { ack:state.seen['c'+client] || 0, rev:state.rev, pending:busy() || !!state.error, error:state.error,
      output:state.output, snapshot:state.snapshot, playbackRev:state.playbackRev, phone:state.phoneClient === client ? state.phone : null, items:queue.list(db) };
  }
  function schedule(ms = 150) {
    if (running || !busy() || state.error || jobs.closed) return;
    jobs.cancel(timer);
    timer = jobs.later(run, Math.max(ms, cooldown - clock()));
  }
  function accept({client, ops}) {
    if (!validId(client) || !Array.isArray(ops) || !ops.length) throw Error('Invalid changes');
    const k = 'c'+client;
    const fresh = ops.filter(o => o.seq > (state.seen[k] || 0));
    if (!fresh.length) return status(client);
    for (const op of fresh) validate(op, host);
    const previous = state;
    state = structuredClone(state);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const op of fresh) {
        if (op.seq <= (state.seen[k] || 0)) continue;
        state.seen[k] = op.seq;
        if (op.queue) {
          const ids = (state.queueIds ||= {});
          const id = op.id < 0 ? ids[k+':'+(-op.id)] : op.id;
          if (op.queue === 'add') {
            queue.add(db, op.item, {first:op.first});
            ids[k+':'+op.seq] = db.prepare('SELECT last_insert_rowid() AS id').get().id;
          }
          if (op.queue === 'clear') queue.clear(db);
          if (op.queue === 'top') queue.toTop(db, id ?? -1);
          if (op.queue === 'remove') queue.remove(db, id ?? -1);
        } else if (op.like) state.likes[op.like] = op;
        else {
          if (op.retry && !state.want) continue;
          const w = state.want ||= {};
          if (op.role !== 'active') {
            if (w.role !== op.role || w.phone !== op.phone) delete w.skipPhone;
            w.role = op.role;
            w.host = op.host;
            w.receiver = op.receiver;
            w.browser = op.browser;
            w.android = op.android;
            w.phone = op.phone;
            w.client = client;
            state.phone = null;
            if (op.role !== 'host') delete w.volume;
          }
          if (op.body) {
            Object.assign(w, {body:op.body, fallback:op.fallback, uri:op.uri, playing:true, sent:0});
            delete w.skipPhone;
            delete w.seek;
            delete w.skips;
          }
          for (const field of ['volume','playing','shuffle','seek']) if (op[field] != null) w[field] = op[field];
          if (op.skip) (w.skips ||= []).push({direction:op.skip});
          if (op.playing === false) { delete w.body; delete w.fallback; delete w.skips; delete w.shuffle; }
          state.until = clock()+600000;
          state.snapshot = null;
          state.output = null;
        }
      }
      if (state.queueIds) {
        const live = new Set(queue.list(db).map(item => item.id));
        for (const [k,id] of Object.entries(state.queueIds)) if (!live.has(id)) delete state.queueIds[k];
      }
      state.rev++;
      if (fresh.some(op => !op.queue)) state.error = null;
      save();
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); state = previous; throw e; }
    if (fresh.some(o => o.queue)) kick?.();
    failures = 0;
    schedule();
    return status(client);
  }

  async function reconcile(s) {
    const w = s.want;
    const current = () => state === s && !jobs.closed;
    async function call(...args) {
      if (!current()) throw Error('Superseded');
      const result = await api(...args);
      if (!current()) throw Error('Superseded');
      return result;
    }
    const before = await call('GET','/me/player?additional_types=episode');
    let device = before.device;
    if (w.role) {
      const {devices = []} = await call('GET','/me/player/devices');
      if (w.role === 'host') {
        if (w.host !== host.id || w.receiver !== host.receiver) throw Error('Lyra moved. Select the output again.');
        const matches = devices.filter(d => d.name === host.receiver);
        if (matches.length !== 1 || !matches[0].id || matches[0].is_restricted) throw Error('Check the Hub speaker in Spotify Connect.');
        device = matches[0];
        if (device.id !== before.device?.id || (w.body && !w.sent)) {
          if (!current()) throw Error('Superseded');
          await prepare();
        }
      } else {
        const phones = devices.filter(d => w.android && d.type?.toLowerCase() === 'smartphone' && d.id &&
          d.id !== w.browser && d.name !== 'Lyra' && d.name !== host.receiver && !d.is_restricted && !d.is_private_session);
        const phone = w.phone ? phones.find(d => d.id === w.phone) : phones.length === 1 ? phones[0] : null;
        device = (!w.skipPhone && phone) || devices.find(d => d.id === w.browser && !d.is_restricted);
        if (!device) throw Error('Open Spotify or Lyra on your phone.');
        s.phoneClient = w.client;
        s.phone = device === phone ? {id:phone.id, name:phone.name} : null;
      }
    }
    if (!device?.id) throw Error('No active Spotify device.');
    const id = device.id, q = 'device_id='+encodeURIComponent(id);
    const same = before.device?.id === id;
    const put = (path, body) => call('PUT','/me/player/'+path+(path.includes('?')?'&':'?')+q, body);
    s.output = {id, name:device.name};
    const matchesSong = w.uri ? [before.item?.uri,before.item?.linked_from?.uri].includes(w.uri)
      : w.body?.context_uri ? before.context?.uri === w.body.context_uri
        : !!before.item?.uri && before.item.uri === w.body?.uris?.[0];
    if (w.body && w.sent && matchesSong && (same || before.is_playing)) {
      delete w.body;
      delete w.fallback;
    }
    // Read back before repeating a write, including after a lost response or restart.
    if (w.body) {
      if (w.sent && clock()-w.sent < 5000) return false;
      w.sent = clock();
      save();
      try { await put('play',w.body); }
      catch (e) {
        if (!w.fallback || ![400,403,404].includes(e.status) || /device not found/i.test(e.message)) throw e;
        await put('play',w.fallback);
      }
      return false;
    }
    if (!same) {
      await call('PUT','/me/player',{device_ids:[id],play:w.playing ?? !!before.is_playing});
      return false;
    }
    if (w.playing != null && w.playing !== before.is_playing) {
      await put(w.playing ? 'play' : 'pause');
      return false;
    }
    if (w.skips?.length) {
      const step = w.skips[0];
      // Never send a relative skip twice after an uncertain network response.
      if (step.sent) {
        if (before.item?.uri === step.from && before.progress_ms >= step.position) {
          if (clock()-step.sent > 12000) {
            w.skips.shift();
            s.error = 'Could not confirm skip. Check the current song.';
          }
          return false;
        }
        w.skips.shift();
        return false;
      }
      Object.assign(step,{sent:clock(),from:before.item?.uri,position:before.progress_ms || 0});
      save();
      if (step.direction === 'next' && queue.list(db).length) await queue.next(db,call);
      else await call('POST','/me/player/'+step.direction+'?'+q);
      return false;
    }
    let changed = false;
    if (w.volume != null && before.device.volume_percent !== w.volume) {
      if (before.device.supports_volume === false) {
        delete w.volume;
        s.error = 'This speaker does not support Spotify volume.';
        return false;
      }
      await put('volume?volume_percent='+w.volume);
      changed = true;
    }
    if (w.seek != null) {
      if (before.progress_ms != null && Math.abs(before.progress_ms-w.seek)<3500) delete w.seek;
      else { await put('seek?position_ms='+w.seek); changed = true; }
    }
    if (w.shuffle != null && before.shuffle_state !== w.shuffle && !before.actions?.disallows?.toggling_shuffle) {
      await put('shuffle?state='+w.shuffle);
      changed = true;
    }
    if (changed) return false;
    s.playbackRev = s.rev;
    s.snapshot = before;
    s.want = null;
    return true;
  }

  async function run() {
    if (running || jobs.closed || !busy() || state.error) return;
    running = true;
    const s = state;
    let delay = 1000;
    try {
      if (s.want && clock() >= s.until) {
        s.error = 'Playback expired. Select the song again.';
        s.want = null;
        return;
      }
      if (s.want) await reconcile(s);
      for (const op of Object.values(s.likes)) {
        if (state !== s || jobs.closed) break;
        await api(op.liked?'PUT':'DELETE','/me/library?uris='+encodeURIComponent(op.like));
        if (state !== s) break;
        setLiked(db,op.like,op.liked,op.meta);
        delete s.likes[op.like];
      }
      failures = 0;
    } catch (e) {
      if (e.retryAfter) cooldown = clock()+e.retryAfter;
      if (state === s) {
        if ((e.status === 404 || (e.status === 403 && /device|restricted/i.test(e.message))) && s.want?.role === 'local' && s.phone && s.want.browser) s.want.skipPhone = true;
        else if ([400,401,403].includes(e.status) || (s.want && clock() >= s.until) || ++failures >= 15) {
          s.error = e.status ? 'Spotify rejected the change ('+e.status+').' : e.message;
        }
        delay = Math.min(30000, 1000 * 2 ** failures);
      }
    } finally {
      running = false;
      if (state === s) save();
      schedule(state === s ? delay : 100);
    }
  }
  schedule();
  return {accept,status,run};
}
