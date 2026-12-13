import { outbound } from './outbound.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { document, hash, schedule, chaseSchedule } from './calendar.mjs';
import { normalise } from './model.mjs';
import { projection, equivalent, synced } from './google.mjs';
import { assignEntries, atlasBase, manageLink, sourceNames } from './sources.mjs';

export const fail = (status, message) => Object.assign(new Error(message), { status });
const googleError = (status, message) => Object.assign(fail(status, message), { source: 'google' });
const optional = async (file, fallback) => {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
};
const same = (a, b) => (a === null || b === null ? a === b : synced.every((k) => equivalent(k, a[k], b[k])));
function merge(base, local, remote) {
  if (same(base, remote) || same(local, remote)) return { value: local };
  if (same(base, local)) return { value: remote };
  if (!base || !local || !remote) return { fields: ['existence'] };
  const value = { ...local },
    fields = [];
  for (const k of synced) {
    if (equivalent(k, local[k], base[k])) value[k] = remote[k];
    else if (!equivalent(k, base[k], remote[k]) && !equivalent(k, local[k], remote[k])) fields.push(k);
  }
  return { value, fields };
}
const allowed = [
  'recurrence',
  'title',
  'start',
  'end',
  'allDay',
  'when',
  'relation',
  'project',
  'assignment',
  'assignments',
  'kind',
  'location',
  'notes',
];
function desired(old, req, id) {
  if (req.op === 'delete') return null;
  const changes = req.changes || {};
  if (Array.isArray(changes) || typeof changes !== 'object') throw fail(400, 'changes must be an object');
  for (const k of Object.keys(changes)) if (!allowed.includes(k)) throw fail(400, 'Unknown field ' + k);
  const e = {
    kind: 'commitment',
    relation: 'on',
    location: '',
    notes: '',
    guests: [],
    project: '',
    ...old,
    ...changes,
    id,
  };
  if (Object.hasOwn(changes, 'assignments')) {
    const choices = changes.assignments;
    if (!choices || Array.isArray(choices) || typeof choices !== 'object') throw fail(400, 'Invalid assignments');
    e.assignments = { ...old?.assignments };
    for (const [source, value] of Object.entries(choices)) {
      if (!sourceNames.includes(source)) throw fail(400, 'Unknown assignment source');
      if (value === null) { delete e.assignments[source]; continue; }
      const ids = Array.isArray(value) ? value : [value];
      if (!ids.length || ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 200))
        throw fail(400, 'Invalid assignment id');
      e.assignments[source] = Array.isArray(value) ? [...new Set(ids)] : value;
    }
  }
  if (changes.when && typeof changes.when !== 'string') throw fail(400, 'Invalid when');
  if (changes.when && !changes.start) Object.assign(e, schedule(changes.when));
  if (changes.start && changes.allDay === undefined) e.allDay = /^\d{4}-\d\d-\d\d$/.test(changes.start);
  if (!['task', 'commitment', 'landscape'].includes(e.kind) || !['on', 'by', 'from'].includes(e.relation))
    throw fail(400, 'Invalid type or date relation');
  for (const k of ['when', 'title', 'project', 'location', 'notes'])
    if (e[k] !== undefined && typeof e[k] !== 'string') throw fail(400, 'Invalid ' + k);
  if (!e.title?.trim() || /[\r\n]/.test(e.title + e.project + (e.when || '')))
    throw fail(400, 'Invalid calendar row');
  if (e.start) {
    let n;
    try {
      n = normalise(e);
    } catch (err) {
      throw fail(400, err.message);
    }
    Object.assign(e, { start: n.start, end: n.end, allDay: n.allDay });
    if (!e.when || changes.start) e.when = displayWhen(e);
  } else if (!e.when) throw fail(400, 'A date or date description is required');
  if (changes.relation)
    e.when =
      (changes.relation === 'on' ? '' : changes.relation + ' ') + e.when.replace(/^(on|by|from)\s+/i, '');
  return e;
}
function displayWhen(e) {
  if (!e.allDay) return e.start + ' to ' + e.end;
  const through = new Date(Date.parse(e.end) - 86400000).toISOString().slice(0, 10);
  return through === e.start ? e.start : e.start + ' to ' + through;
}
const applied = (e, v) => {
  if (!v) return null;
  const out = { ...e, ...v, ...v.schedule };
  delete out.schedule;
  if (!e.when || !equivalent('schedule', projection(e).schedule, v.schedule)) out.when = displayWhen(out);
  return out;
};

export function calendarService({ dir, core, provider, writeCalendar, lookups = async () => ({}), atlas = atlasBase(),peer,now }) {
  // The explicitly injected vault writer supports the older integration fixtures.
  // Installed instances use the split stores and the outbound-only publisher.
  if (!writeCalendar) return outbound({dir,core,provider,lookups,atlas,peer,now},desired);
  const seed = path.join(core, 'Calendar.md');
  const file = writeCalendar ? seed : path.join(dir,'calendar.json'),
    journal = path.join(dir, 'calendar-sync.json');
  const local = {
    mnemo: { refreshedAt: null, error: null },
    waitingFor: { refreshedAt: null, error: null },
  };
  async function sourceText(name, filename, parse = text => text) {
    try {
      const value = parse(await fs.readFile(filename, 'utf8'));
      local[name] = { refreshedAt: new Date().toISOString(), error: null };
      return value;
    } catch (e) {
      local[name].error = 'Cannot read ' + path.basename(filename) + ' (' + (e.code || 'read error') + ')';
      throw e;
    }
  }
  async function persist(text, initial = false) {
    const entries = document(text).entries;
    await fs.mkdir(dir, {recursive:true});
    const tmp = file + '.' + randomUUID();
    await fs.writeFile(tmp, JSON.stringify({text, entries}), {mode:0o600});
    if (!initial) return fs.rename(tmp,file);
    try { await fs.link(tmp,file); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    finally { await fs.unlink(tmp); }
  }
  async function read() {
    if (writeCalendar) return sourceText('mnemo',file);
    const decode = raw => JSON.parse(raw).text;
    try { return await sourceText('mnemo',file,decode); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const text = await optional(seed, '# Calendar\n');
      await persist(document(text).identify(), true);
      return sourceText('mnemo',file,decode);
    }
  }
  let chain = Promise.resolve();
  const serial = (fn) => {
    const job = chain.then(fn);
    chain = job.catch(() => {});
    return job;
  };
  let lastError = null;
  const state = async () =>
    JSON.parse(await optional(journal, '{"bases":{},"pending":{},"conflicts":{},"done":{}}'));
  async function save(s) {
    await fs.mkdir(dir, { recursive: true });
    const tmp = journal + '.' + randomUUID();
    await fs.writeFile(tmp, JSON.stringify(s), { mode: 0o600 });
    await fs.rename(tmp, journal);
  }
  async function commitText(before, after) {
    if (writeCalendar) await writeCalendar({ beforeHash: hash(before), text: after });
    else {
      if (await read() !== before) throw fail(409,'Calendar changed during sync; retry');
      await persist(after);
    }
    if ((await read()) !== after) throw fail(503, 'Canonical write not visible yet');
  }
  async function edit(id, e, expected) {
    const before = await read(),
      doc = document(before),
      old = doc.entries.find((x) => x.id === id) || null;
    if (JSON.stringify(old) !== JSON.stringify(expected))
      throw fail(409, 'Calendar changed during sync; retry');
    if (!old && !e) return;
    const after = doc.edit(id, e);
    if (before !== after) await commitText(before, after);
  }
  const missingAsEmpty = e => { if (e.code === 'ENOENT') return ''; throw e; };
  async function entries(chase = false, filters = {}) {
    const rows = document(await read().catch(missingAsEmpty)).entries;
    const legacy = JSON.parse(await optional(path.join(dir, 'entries.json'), '{"entries":[]}'));
    const ids = new Set(rows.map((r) => r.id));
    const s = await state();
    for (const e of legacy.entries)
      if (!ids.has(e.id) && !s.bases[e.id] && !s.migrated?.includes(e.id))
        rows.push({ ...e, legacy: true, readOnly: true });
    if (chase) {
      if (writeCalendar) {
        const waiting = await sourceText('waitingFor', path.join(core, 'Waiting For.md'), text => document(text, true).entries).catch(() => []);
        rows.push(...waiting);
      } else {
        const athena = (await lookups()).athena;
        local.waitingFor = { refreshedAt: athena?.refreshedAt, error: athena?.error };
        for (const node of athena?.nodes || []) {
          const when = node.details?.chaseBy;
          if (node.type !== 'waiting-for' || node.state !== 'waiting' || !when || node.archived) continue;
          rows.push({ id:'chase-' + node.id, when, ...chaseSchedule(when), title:node.details.waitingOn || node.title,
            person:node.details.person, kind:'task', relation:'on', readOnly:true, guests:[], project:'' });
        }
      }
    }
    return assignEntries(rows, await lookups(), filters);
  }
  async function reconcile(s, id, remote, retried = false) {
    const row = document(await read()).entries.find((x) => x.id === id) || null;
    let job = s.pending[id];
    const past = s.bases[id];
    let local = row;
    if (job) {
      // Apply only the caller's changes. Preserve independent edits made in the vault since dispatch.
      if (job.original && row && job.request.op === 'update' && !job.request.resolution) {
        const overlap = Object.keys(job.request.changes || {}).filter(
          (k) => !equivalent(k, row[k], job.original[k]) && !equivalent(k, row[k], job.target[k]),
        );
        if (overlap.length) return conflict(overlap);
        local = desired(row, job.request, id);
      } else {
        if (
          row &&
          job.request.op === 'delete' &&
          job.original &&
          !same(projection(row), projection(job.original))
        )
          return conflict(['existence']);
        if (!row && job.original && job.request.op === 'update') return conflict(['existence']);
        if (row && job.request.op === 'create' && !same(projection(row), projection(job.target)))
          return conflict(['existence']);
        local = job.target;
      }
    }
    const gid = job?.google || past?.google || row?.source?.google || remote?.id;
    let remoteEntry = remote?.entry || null;
    const remoteValue = projection(remoteEntry);
    const base = job ? job.base : (past?.value ?? null);
    const bound = !!gid;
    const result = bound ? merge(base, projection(local), remoteValue) : { value: projection(local) };
    function conflict(fields) {
      s.conflicts[id] = {
        id,
        fields,
        base: job ? job.base : (past?.value ?? null),
        local: job ? job.target : row,
        remote: remote?.entry || null,
        request: job?.request || { op: 'refresh', id },
      };
      return save(s);
    }
    // A missing identity can also mean a table was reformatted. Require a decision before deleting its Google event.
    if (!job && !row && base && remoteValue) return conflict(['existence']);
    if (result.fields?.length) return conflict(result.fields);
    let value = result.value;
    if (bound && !same(value, remoteValue)) {
      if (value && !value.schedule.start) return conflict(['schedule']);
      if (!job) {
        job = {
          request: {
            op: local ? 'update' : 'delete',
            id,
            requestId: randomUUID(),
            origin: 'calendar-refresh',
            changes: {},
          },
          original: row,
          target: local,
          google: gid,
          base,
        };
        s.pending[id] = job;
        await save(s);
      }
      const patch =
        value &&
        Object.fromEntries(
          synced
            .filter((k) => !remoteValue || !equivalent(k, value[k], remoteValue[k]))
            .map((k) => [k, value[k]]),
        );
      try {
        await googleCall('write', gid, patch, remote?.etag, !remoteValue, job?.request);
      } catch (e) {
        if (![409, 412].includes(e.status)) throw e;
        if (retried) throw googleError(503, 'Google changed again during the write');
        return reconcile(s, id, await googleCall('get', gid), true);
      }
      const verified = await googleCall('get', gid);
      if (!same(value, projection(verified?.entry || null))) throw googleError(503, 'Google verification pending');
      remoteEntry = verified?.entry || null;
      if (
        job.request.guests?.some(
          (email) => !remoteEntry?.guests?.some((g) => g.toLowerCase() === email.toLowerCase()),
        )
      )
        throw googleError(503, 'Google guest verification pending');
      value = projection(remoteEntry);
    }
    const template = local || remoteEntry;
    let next = value
      ? applied({ ...template, id, source: bound ? { google: gid } : template.source || {} }, value)
      : null;
    if (next && remoteEntry)
      Object.assign(next, {
        guests: remoteEntry.guests || [],
        meet: remoteEntry.meet || '',
        link: remoteEntry.link || '',
      });
    if (next && !next.kind) next.kind = 'commitment';
    // Unchanged rows retain original cells, spacing and legacy identity.
    if (
      !row ||
      !next ||
      !same(projection(row), value) ||
      job ||
      row.source?.google !== gid ||
      row.meet !== next.meet ||
      row.link !== next.link ||
      JSON.stringify(row.guests) !== JSON.stringify(next.guests)
    )
      await edit(id, next, row);
    if (bound) s.bases[id] = { google: gid, value };
    if (job) {
      s.done[job.request.requestId] = { id };
      if (job.supersedes) s.done[job.supersedes] = { id };
      delete s.pending[id];
    }
    delete s.conflicts[id];
    await save(s);
  }

  async function googleCall(method, ...args) {
    try { return await provider[method](...args); }
    catch (e) { e.source = 'google'; throw e; }
  }
  async function run(s, only) {
    try {
      const result = await sync(s, only);
      lastError = null;
      return result;
    } catch (e) {
      lastError = e.message;
      if (e.source === 'google') {
        s.googleError = e.message;
        await save(s);
      }
      throw e;
    }
  }
  async function sync(s, only) {
    const connected = provider.connected(),
      account = provider.account?.();
    if (connected && account && s.account && account !== s.account)
      throw googleError(409, 'Google calendar account differs from the sync journal');
    if (account && !s.account) {
      s.account = account;
      await save(s);
    }
    const events = connected ? await googleCall('list') : [];
    const before = await read(),
      identified = document(before).identify();
    if (before !== identified) await commitText(before, identified);
    const legacy = JSON.parse(await optional(path.join(dir, 'entries.json'), '{"entries":[]}'));
    s.migrated ||= [];
    for (const entry of legacy.entries) {
      if (s.migrated.includes(entry.id)) continue;
      const canonical = document(await read()).entries.find((row) => row.id === entry.id);
      if (!canonical) {
        const migrated = {
          ...entry,
          kind: entry.kind === 'action' ? 'task' : entry.kind || 'commitment',
          when: displayWhen(entry),
        };
        await edit(entry.id, migrated, null);
      }
      if (entry.source?.google && !s.bases[entry.id])
        s.bases[entry.id] = { google: entry.source.google, value: projection(entry) };
      s.migrated.push(entry.id);
      await save(s);
    }
    const snapshot = await read(),
      rows = document(snapshot).entries;
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ids = new Map(Object.entries(s.bases).map(([id, b]) => [b.google, id]));
    for (const row of rows) {
      const google = row.source?.google;
      if (!google) continue;
      if (ids.has(google) && ids.get(google) !== row.id) throw fail(409, 'Ambiguous Google identity in calendar');
      ids.set(google, row.id);
    }
    for (const [id, p] of Object.entries(s.pending)) if (p.google) ids.set(p.google, id);
    const remote = new Map(events.map((ev) => [ev.id, ev]));
    // A first pull can contain hundreds of appointments. Commit new rows together under one vault lock.
    const additions = [],
      imported = [];
    for (const ev of events)
      if (ev.entry && !ids.has(ev.id)) {
        const id = 'google-' + hash(ev.id).slice(0, 32);
        if (byId.has(id)) throw fail(409, 'Google identity collides with an existing row');
        const entry = {
          ...ev.entry,
          id,
          source: { google: ev.id },
          kind: ev.entry.kind || 'commitment',
          when: displayWhen(ev.entry),
        };
        additions.push(entry);
        imported.push([id, { google: ev.id, value: projection(entry) }]);
      }
    if (imported.length) {
      await commitText(snapshot, document(snapshot).insert(additions));
      Object.assign(s.bases, Object.fromEntries(imported));
      await save(s);
    }
    const errors = [];
    for (const [gid, id] of ids) {
      if (!connected || s.conflicts[id]) continue;
      try {
        const event = remote.get(gid) || (await googleCall('get', gid)),
          row = byId.get(id),
          base = s.bases[id];
        if (
          !s.pending[id] &&
          base &&
          same(base.value, projection(row)) &&
          same(base.value, projection(event?.entry)) &&
          (row?.meet || '') === (event?.entry?.meet || '') &&
          (row?.link || '') === (event?.entry?.link || '') &&
          JSON.stringify(row?.guests || []) === JSON.stringify(event?.entry?.guests || [])
        )
          continue;
        await reconcile(s, id, event);
      } catch (e) {
        errors.push(e);
      }
    }
    for (const [id, job] of Object.entries(s.pending)) {
      if (s.conflicts[id]) continue;
      if (!job.google) await reconcile(s, id, null);
      else if (!connected && !job.offlineApplied) {
        const row = document(await read()).entries.find((e) => e.id === id) || null;
        if (JSON.stringify(row) === JSON.stringify(job.original))
          await edit(id, job.target && { ...job.target, source: { google: job.google } }, row);
        else if (!same(projection(row), projection(job.target)))
          throw fail(409, 'Calendar changed before offline write');
        job.offlineApplied = true;
        await save(s);
      }
    }
    if (errors.length) throw errors[0];
    s.refreshedAt = new Date().toISOString();
    if (connected) {
      s.googleRefreshedAt = s.refreshedAt;
      s.googleError = null;
    }
    await save(s);
    const entry = only && document(await read()).entries.find(e => e.id === only);
    return {
      connected,
      pending: Object.keys(s.pending).length,
      conflicts: Object.keys(s.conflicts).length,
      ...(only && {
        id: only,
        queued: !!s.pending[only],
        entry: entry ? assignEntries([entry], await lookups())[0] : null,
        conflict: s.conflicts[only] || null,
      }),
    };
  }
  async function status() {
    const s = await state();
    const sources = {};
    const names = { mnemo: file, waitingFor: path.join(core, 'Waiting For.md') };
    for (const [name, filename] of Object.entries(names)) {
      const enabled = await fs.access(filename).then(() => true, () => false);
      sources[name] = { ...local[name], enabled, manageUrl: manageLink(atlas, 'apps') };
    }
    for (const [name, { nodes, ...info }] of Object.entries(await lookups())) sources[name] = info;
    if (!writeCalendar) sources.waitingFor = { ...sources.athena };
    sources.google = { enabled: provider.connected(), refreshedAt: s.googleRefreshedAt || null,
      error: s.googleError || null, manageUrl: manageLink(atlas, 'connections') };
    for (const [name, info] of Object.entries(sources))
      info.refreshedAt ||= s.sourceRefreshes?.[name] || null;
    return {
      connected: sources.google.enabled,
      canonical: sources.mnemo.enabled,
      sources,
      refreshedAt: s.refreshedAt || null,
      error: lastError,
      pending: Object.keys(s.pending).length,
      conflicts: Object.keys(s.conflicts).length,
    };
  }
  let refreshing;
  function refresh() {
    // Both trusted and view refreshes share the same sync job and source snapshot.
    return refreshing ??= serial(async () => {
      await lookups(true);
      const s = await state();
      let projected, result, sources;
      try { result = await run(s); }
      finally {
        projected = await entries(true);
        ({ sources } = await status());
        s.sourceRefreshes = Object.fromEntries(Object.entries(sources).map(([name, info]) => [name, info.refreshedAt]));
        await save(s);
      }
      return { ...result, entryCount: projected.length, sources };
    }).finally(() => { refreshing = null; });
  }
  return {
    entries, lookups, status,
    conflicts: async () => Object.values((await state()).conflicts),
    refresh,
    mutate: (req) =>
      serial(async () => {
        if (
          !req ||
          !['create', 'update', 'delete', 'resolve'].includes(req.op) ||
          !/^[-a-zA-Z0-9_]{1,120}$/.test(req.requestId || '') ||
          Object.hasOwn(Object.prototype, req.requestId)
        )
          throw fail(400, 'Provide op and stable requestId');
        const s = await state(),
          id = req.id || (req.op === 'create' ? 'entry-' + hash(req.requestId).slice(0, 32) : '');
        if (!/^[-a-zA-Z0-9_]{1,120}$/.test(id) || Object.hasOwn(Object.prototype, id))
          throw fail(400, 'Invalid entry id');
        if (s.done[req.requestId]) return { ...s.done[req.requestId], replayed: true };
        if (s.pending[id]?.request.requestId === req.requestId) return run(s, id);
        if (Object.values(s.pending).some((j) => j.request.requestId === req.requestId))
          throw fail(409, 'requestId already belongs to a pending operation');
        const old = document(await read()).entries.find((e) => e.id === id);
        let google = old?.source?.google || s.bases[id]?.google,
          base = s.bases[id]?.value ?? null;
        let intent = req,
          baseline = old;
        if (req.op === 'resolve') {
          const c = s.conflicts[id];
          if (!c) throw fail(404, 'No such conflict');
          if (req.expectedConflictHash !== undefined && req.expectedConflictHash !== hash(JSON.stringify(c)))
            throw fail(409, 'The conflict changed before this answer was applied');
          if (!provider.connected() && (google || s.pending[id]?.google))
            throw fail(503, 'Reconnect Google to resolve');
          google ||= s.pending[id]?.google || c.remote?.source?.google;
          base = projection(c.remote);
          if (!['update', 'delete', 'create'].includes(req.resolution))
            throw fail(400, 'Provide resolution and changes');
          intent = { ...req, op: req.resolution };
          if (c.local && c.remote && c.base) {
            const local = projection(c.local),
              remote = projection(c.remote);
            const combined = Object.fromEntries(
              synced.map((k) => [k, equivalent(k, local[k], c.base[k]) ? remote[k] : local[k]]),
            );
            baseline = applied({ ...c.local, id }, combined);
          } else baseline = c.local || c.remote || old;
        } else {
          if (s.pending[id] || s.conflicts[id]) throw fail(409, 'Entry already has pending work');
          if (req.op === 'create' ? !!old : !old) throw fail(old ? 409 : 404, 'Entry unavailable');
        }
        const target = desired(baseline, intent, id);
        if (
          req.guests !== undefined &&
          (!Array.isArray(req.guests) ||
            req.guests.length > 20 ||
            req.guests.some((email) => typeof email !== 'string' || !/^\S+@[^\s@,;<>]+\.\w+$/.test(email)))
        )
          throw fail(400, 'Invalid invite list');
        if ((req.guests?.length || req.meet) && (req.op !== 'create' || req.google !== true))
          throw fail(400, 'Invites and Meet require a new Google event');
        if (req.google === true && !google) {
          if (!target?.start) throw fail(400, 'Google requires an exact date');
          google = hash('chronos:' + id);
        }
        s.pending[id] = {
          request: intent,
          original: old || null,
          target,
          google,
          base,
          supersedes: s.pending[id]?.request.requestId,
        };
        delete s.conflicts[id];
        await save(s);
        return run(s, id);
      }),
  };
}
