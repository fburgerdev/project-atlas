import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, writeFileSync, openSync, closeSync, fsyncSync, renameSync } from 'node:fs';
import path from 'node:path';

const deviceName = /^[a-z0-9][a-z0-9-]{0,80}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function check(condition, message) {
  if (!condition) throw new Error(message);
}

// One coordinator per Atlas process. The journal belongs to this device and must live outside replicated data.
export function createDirector({ file, device, initialDirector, peers = [], request, bootstrapReady = true, contract = '', ready = () => true, checkpoint = async () => null, apply = async () => {} }) {
  const members = [device, ...peers].sort();
  peers = [...peers];
  check(members.every(id => typeof id === 'string' && deviceName.test(id))
    && new Set(members).size === members.length && members.includes(initialDirector), 'Invalid director pairing');
  const group = JSON.stringify([initialDirector, members]);
  let state;
  function persist(next) {
    next = { ...next, paired: peers.length > 0, active: next.owner === device && ['stable','checking'].includes(next.phase) };
    const fd = openSync(file + '.tmp', 'w', 0o600);
    try { writeFileSync(fd, JSON.stringify(next)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(file + '.tmp', file);
    state = next;
    if (process.platform !== 'win32') {
      const dir = openSync(path.dirname(file), 'r');
      try { fsyncSync(dir); } finally { closeSync(dir); }
    }
  }
  function validTransfer(t) {
    return t && t.group === group && uuid.test(t.id) && members.includes(t.from)
      && members.includes(t.to) && t.from !== t.to && Number.isSafeInteger(t.epoch) && t.epoch > 0;
  }
  try { state = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    persist({ group, device, owner: initialDirector, epoch: 0, phase: bootstrapReady ? 'stable' : 'uninitialized', pending: null, receipt: null, received: {} });
  }
  // An existing single-device installation may join an explicitly configured group once.
  if (peers.length && state.device === device && state.group === JSON.stringify([device,[device]])
    && state.owner === device && state.phase === 'stable' && state.epoch === 0 && state.pending === null)
    persist({ ...state, group, owner: initialDirector, phase: bootstrapReady ? 'stable' : 'uninitialized' });
  check(state.group === group && state.device === device && members.includes(state.owner)
    && Number.isSafeInteger(state.epoch) && state.epoch >= 0
    && state.received && typeof state.received === 'object' && !Array.isArray(state.received)
    && Object.values(state.received).every(t => validTransfer(t) && t.to === device && t.epoch <= state.epoch)
    && (state.receipt === null || validTransfer(state.receipt)), 'Invalid director journal or pairing changed');
  if (state.phase === 'uninitialized') {
    check(state.owner === initialDirector && state.epoch === 0 && state.pending === null && state.receipt === null && !Object.keys(state.received).length, 'Invalid initial director state');
    if (bootstrapReady) persist({...state,phase:'stable'});
  }
  const p = state.pending;
  check((['stable','uninitialized'].includes(state.phase) && p === null)
    || (validTransfer(p) && p.epoch > state.epoch && (state.phase === 'prepared'
      ? p.to === device && state.owner !== device
      : ['checking','draining','fenced'].includes(state.phase) && p.from === device && state.owner === device)),
  'Inconsistent director phase');
  let busy = false;
  const work = new Set();
  const admitted = new AsyncLocalStorage();
  const active = () => state.owner === device && ['stable','checking'].includes(state.phase);
  const status = () => {
    const { received, ...publicState } = state;
    return structuredClone({ ...publicState, active: active(), paired: peers.length > 0, peers, inFlight: work.size });
  };
  async function run(fn) {
    check(active() || work.has(admitted.getStore()), 'Director is inactive or draining');
    const task = Promise.resolve().then(() => admitted.run(task, fn));
    work.add(task);
    try { return await task; } finally { work.delete(task); }
  }
  async function exclusive(fn) {
    check(!busy, 'Director control is busy');
    busy = true;
    try { return await fn(); } finally { busy = false; }
  }
  const matches = (a,b) => a && b && ['id','group','from','to','epoch'].every(k => a[k] === b[k]);
  async function receive(from, op, t) {
    check(peers.includes(from), 'Unpaired director peer');
    if (op === 'status') return status();
    return exclusive(async () => {
      check(validTransfer(t) && t.from === from && t.to === device && t.contract === contract, 'Incompatible director transfer');
      if (op === 'activate' && matches(state.received[t.id],t))
        return { ...status(), receipt: state.received[t.id] };
      check(t.epoch > state.epoch && state.owner !== device, 'Director epoch or owner conflict');
      check(t.epoch !== state.epoch + 1 || t.from === state.owner, 'Director grant from unexpected owner');
      if (op === 'prepare') {
        check(state.phase === 'stable' || matches(state.pending,t), 'Different director transfer pending');
        check(await ready() === true, 'Target director is not ready');
        persist({ ...state, phase: 'prepared', pending: t });
      } else {
        check(op === 'activate' && state.phase === 'prepared' && matches(state.pending,t), 'Matching preparation required');
        check(await ready() === true, 'Target director is not ready');
        await apply(t.checkpoint);
        persist({ ...state, owner: device, epoch: t.epoch, phase: 'stable', pending: null, receipt: t,
          received: { ...state.received, [t.id]: t } });
      }
      return status();
    });
  }
  async function advance() {
    const t = state.pending;
    check(t?.from === device, 'No outgoing director handover');
    if (state.phase === 'checking') {
      const ack = await request(t.to, 'prepare', t);
      check(ack?.device === t.to && ack.phase === 'prepared' && matches(ack.pending,t), 'Invalid director readiness acknowledgement');
      persist({ ...state, phase: 'draining' });
    }
    if (state.phase === 'draining') {
      while (work.size) await Promise.allSettled([...work]);
      let revision;
      try { revision = await checkpoint(); }
      catch (error) { persist({ ...state, phase: 'checking' }); throw error; }
      persist({ ...state, phase: 'fenced', pending: { ...t, checkpoint: revision } });
    }
    const ack = await request(t.to, 'activate', state.pending);
    check(ack?.device === t.to && ack.epoch >= t.epoch && matches(ack.receipt,t), 'Invalid director activation receipt');
    persist({ ...state, phase: 'stable', pending: null, owner: t.to, epoch: t.epoch, receipt: t });
    return status();
  }
  const retry = () => exclusive(advance);
  function move(target) {
    return exclusive(async () => {
      check(peers.includes(target) && state.phase === 'stable' && active(), 'Director cannot move to this target');
      const t = { group, contract, id: randomUUID(), from: device, to: target, epoch: state.epoch + 1 };
      persist({ ...state, phase: 'checking', pending: t });
      return advance();
    });
  }
  return { status, run, receive, move, retry };
}
