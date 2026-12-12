import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, openSync, fsyncSync, closeSync } from 'node:fs';
import path from 'node:path';

const name = /^[a-z0-9][a-z0-9-]{0,80}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const phases = ['checking', 'stopping', 'publishing', 'sending', 'away', 'prepared', 'applying', 'starting', 'here'];
const validName = value => typeof value === 'string' && name.test(value) && !Object.hasOwn(Object.prototype, value);
function requireState(ok, reason) { if (!ok) throw new Error(reason); }

// Bridges the per-device journal to the runner and serialized data home.
export function transferAdapters({ runner, data, activating, preflight, installed }) {
  async function drain(app) {
    runner.transfer.fence(app);
    await runner.transfer.quiesce(app);
  }
  return {
    async preflight(app, role, peer) {
      const contract = await preflight(app, role, peer);
      const state = runner.transfer.inspect(app);
      requireState(state.supported, state.reason);
      requireState(role === 'target' ? !state.running : state.running && !state.fenced,
        role === 'target' ? 'Target already runs this app' : 'Source has no verified running app');
      return { ...await data.preflight(app, { role }), contract };
    },
    async reserve(app) {
      requireState(!runner.transfer.inspect(app).running, 'Target already runs this app');
      await drain(app);
    },
    stop: drain,
    publish: async (app, expected, record) => (await data.publish(app, expected, record)).revision,
    apply: (app, id, revision, record) => data.receive(app, revision, record),
    async verifyActive(app) {
      const state = runner.transfer.inspect(app);
      requireState(state.supported && state.running && !state.fenced && await runner.health(app), 'Target app is not ready');
    },
    async start(app) {
      if (!runner.transfer.inspect(app).running) await drain(app);
      activating.add(app);
      try { await runner.transfer.activate(app); }
      finally { activating.delete(app); }
      requireState(await runner.health(app), 'Target app health check failed');
      await installed(app);
    },
  };
}

// All decisions for an app are serialized. The journal lives outside the replicated data home.
// A receiver keeps its completed receipts even after the app leaves on a later transfer.
export function createTransferCoordinator({ file, device, peers, preflight, reserve = async () => {}, stop, publish, apply, start, verifyActive, verifyOwner = async () => {}, publishOwner = async () => {}, request }) {
  let state = { apps: {}, receipts: {} };
  try { state = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const [app, record] of Object.entries(state.apps)) {
    requireState(validName(app) && record.app === app && uuid.test(record.id) && phases.includes(record.phase)
      && validName(record.from) && validName(record.to), 'Invalid handover journal');
  }
  requireState(state.receipts && typeof state.receipts === 'object', 'Invalid handover receipts');
  const locks = new Set();
  const writes = new Map();
  async function exclusive(app, fn) {
    requireState(validName(app) && !locks.has(app) && !writes.has(app), 'App is busy or invalid');
    locks.add(app);
    try { return await fn(); } finally { locks.delete(app); }
  }
  function save(record, received = false) {
    const next = { apps: { ...state.apps, [record.app]: record }, receipts: { ...state.receipts } };
    if (received) next.receipts[record.id] = { app: record.app, from: record.from, revision: record.revision };
    const tmp = file + '.tmp';
    const fd = openSync(tmp, 'w', 0o600);
    try { writeFileSync(fd, JSON.stringify(next)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, file);
    state = next;
    if (process.platform !== 'win32') {
      const dir = openSync(path.dirname(file), 'r');
      try { fsyncSync(dir); } finally { closeSync(dir); }
    }
    return record;
  }
  const permitsRun = app => !state.apps[app] || ['checking', 'here'].includes(state.apps[app].phase);
  async function move(app, target, retryId, previousId) {
    return exclusive(app, async () => {
      const from = await device();
      requireState(validName(from) && validName(target) && from !== target && peers().includes(target), 'Unknown target device');
      let r = state.apps[app];
      let checked;
      if (previousId) {
        requireState(r && (r.phase === 'here' && r.id === previousId && r.from === target ||
          r.previous === previousId && r.from === from && r.to === target), 'Return request has expired');
        if (r.previous === previousId && r.from === from && r.to === target) retryId = r.id;
      }
      if (retryId) {
        requireState(r && r.id === retryId && r.from === from && r.to === target, 'Handover has changed');
        if (r.phase === 'away') return r;
      } else {
        requireState(!r || r.phase === 'here', 'App already has a handover');
        checked = await preflight(app, 'source') || {};
        r = save({ app, id: randomUUID(), from, to: target, previous: r?.id, phase: 'checking' });
      }
      const step = (phase, fields = {}) => { r = save({ ...r, ...fields, phase, error: '' }); };
      try {
        if (r.phase === 'checking') {
          await verifyOwner(r);
          checked ||= await preflight(app, 'source') || {};
          const base = checked.revision ?? null;
          const prepared = await request(target, 'prepare', { ...r, base, contract: checked.contract });
          requireState(prepared?.id === r.id && (prepared.base ?? null) === base && prepared.contract === checked.contract,
            'Target has not confirmed the same transfer repository, identity and revision');
          step('stopping', { base });
        }
        if (r.phase === 'stopping') { await stop(app, r.id); step('publishing'); }
        if (r.phase === 'publishing') { const revision = await publish(app, r.base, r); step('sending', { revision }); }
        if (r.phase === 'sending') {
          const ack = await request(target, 'activate', r);
          requireState(ack?.id === r.id && ack.revision === r.revision && ack.active === true, 'Target has not confirmed activation');
          step('away');
        }
        return r;
      } catch (error) { save({ ...r, error: error.message }); throw error; }
    });
  }
  async function receive(peer, op, message) {
    const { app, id, from, to, revision } = message;
    return exclusive(app, async () => {
      requireState(uuid.test(id) && from === peer && to === await device() && peers().includes(from), 'Unknown transfer');
      const receipt = state.receipts[id];
      if (receipt) {
        requireState(receipt.app === app && receipt.from === from && (op === 'prepare' || receipt.revision === revision), 'Receipt mismatch');
        const active = state.apps[app]?.id === id && state.apps[app].phase === 'here';
        if (active) await verifyActive?.(app);
        return { id, revision: receipt.revision, active };
      }
      let r = state.apps[app];
      if (op === 'prepare') {
        const check = async () => {
          await verifyOwner(message);
          const checked = await preflight(app, 'target', peer) || {};
          const base = checked.revision ?? null;
          requireState(base === (message.base ?? null) && checked.contract === message.contract,
            'Devices disagree on transfer repository, identity or revision');
          return { id, base, contract: checked.contract, beforeReserve: checked.beforeReserve };
        };
        // Changing a legacy service is only safe after ownership and the
        // contract agree and the target has a durable record for retry.
        const finish = async ({beforeReserve, ...reply}) => {
          await beforeReserve?.();
          await reserve(app);
          return reply;
        };
        if (r?.id === id && r.from === from && r.to === to) {
          if (r.phase === 'prepared') {
            return finish(await check());
          }
          return { id, base: r.base };
        }
        requireState(!r || r.phase === 'away', 'Device already owns or is transferring this app');
        const prepared = await check();
        save({ app, id, from, to, base: prepared.base, previous: r?.id, phase: 'prepared' });
        return finish(prepared);
      }
      const validRevision = app === 'lyra' ? Number.isSafeInteger(revision) && revision > 0 : /^[a-f0-9]{40,64}$/.test(revision);
      requireState(op === 'activate' && r?.id === id && r.from === from && r.to === to && validRevision
        && (!r.revision || r.revision === revision), 'No matching prepared transfer');
      try {
        await verifyOwner(r);
        if (r.phase === 'prepared') r = save({ ...r, phase: 'applying', revision });
        if (r.phase === 'applying') { await apply(app, id, revision, r); r = save({ ...r, phase: 'starting' }); }
        requireState(r.phase === 'starting', 'Unexpected activation phase');
        await start(app, id, r);
        // The source is durably fenced. Commit the healthy target at the
        // director before acknowledging. Replaying this ID must be idempotent.
        await publishOwner(r);
        save({ ...r, phase: 'here', error: '' }, true);
        return { id, revision, active: true };
      } catch (error) { save({ ...r, error: error.message }); throw error; }
    });
  }
  async function localWrite(app, fn) {
    requireState(validName(app) && !locks.has(app) && permitsRun(app), 'This device is fenced for handover');
    writes.set(app, (writes.get(app) || 0) + 1);
    try { return await fn(); }
    finally {
      const count = writes.get(app) - 1;
      if (count) writes.set(app, count); else writes.delete(app);
    }
  }
  // A publication can outlive the requesting connection. Keep its transfer
  // generation stable until the original Director finishes the merge.
  function withRemoteOwner(app, peer, transfer, fn) {
    return exclusive(app, async () => {
      const row = state.apps[app];
      requireState(row?.phase === 'away' && row.to === peer && row.id === transfer,
        'Current handover to this peer required');
      return fn();
    });
  }
  return { move, receive, permitsRun, localWrite, withRemoteOwner, records: () => structuredClone(state.apps) };
}
