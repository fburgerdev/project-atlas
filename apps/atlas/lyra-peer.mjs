import fs from 'node:fs';
import path from 'node:path';

// Keep the launch grant and unpublished checkpoint intent on this device.
// The shared record is checked again for every publication and transfer.
export function lyraPeer({ file, device, read, bootstrap, publish, retryPending, release, restore, prepare, credentials,
  service, canPublish, runtimeReady, verify = async () => {}, checkStandby, repoReady = async () => {}, initialOwner }) {
  let state = null;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  let busy = false;
  function save(changes) {
    const next = { ...state, device, ...changes };
    fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600, flush: true });
    fs.renameSync(file + '.tmp', file);
    if (process.platform !== 'win32') {
      const fd = fs.openSync(path.dirname(file), 'r');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
    state = next;
  }
  const ready = () => state?.device === device && state.prepared === true;
  const grant = () => ready() && state.owner === device && Number.isSafeInteger(state.epoch) && state.epoch > 0 &&
    Number.isSafeInteger(state.revision) && state.revision > 0;
  async function exclusive(fn) {
    if (busy) throw new Error('Lyra publication or preparation is in progress');
    busy = true;
    try { return await fn(); } finally { busy = false; }
  }
  function owned(record) {
    if (!grant() || record?.owner !== device || record.epoch !== state.epoch)
      throw new Error('Lyra publication owner or epoch changed');
  }
  function reconcile(record) {
    if (record.revision === state.revision) return;
    if (state.pending && state.snapshot && record.snapshot === state.snapshot && record.revision === state.revision + 1) {
      save({ revision: record.revision, pending: false, error: '' });
      return;
    }
    throw new Error('Pending Lyra publication needs reconciliation');
  }
  return {
    status: () => ({ prepared: ready(), owner: state?.owner, epoch: state?.epoch,
      revision: state?.revision, pending: !!state?.pending, error: state?.error || '' }),
    mayRun: grant,
    adoptionIntent: () => state?.device === device ? structuredClone(state.adoptionIntent) : null,
    adoptionPartner: () => state?.adoptionPartner,
    adoptionSource: () => state?.device === device && state.adoptionIntent ? state.adoptionSource : undefined,
    finishAdoption(partner) {
      if (ready() && state.adoptionIntent) save({adoptionIntent:null, adoptionSource:null, adoptionPartner:partner});
    },
    async verifyStandby(record) {
      if (ready() && record?.owner !== device)
        await checkStandby?.([state.releasedSnapshot, state.preparedSnapshot, record?.snapshot]);
    },
    async prepare(adoption) {
      return exclusive(async () => {
        if (state && state.device !== device) throw new Error('Lyra device identity changed. Restore the original device journal');
        if (state?.adoptionIntent && !adoption) throw new Error('Resume the verified Lyra adoption first');
        if (!adoption && !ready() && !initialOwner) throw new Error('Use Adopt existing Lyra to select the initial owner');
        await repoReady();
        if (adoption) {
          if (state?.prepared) throw new Error('Lyra already has a local grant');
          const current = await read();
          // A retry can observe the first publication created by this intent.
          // A different epoch or later handover needs its own authority check.
          const observed = current ? [current.owner,current.epoch,current.revision,current.snapshot] : null;
          const expected = adoption.intent.published;
          const bootstrapped = !expected && current?.epoch === 1 && current.revision === 1 && !current.transfer;
          if (!bootstrapped && JSON.stringify(observed) !== JSON.stringify(expected))
            throw new Error('Lyra publication changed since the verified adoption decision');
          if (current && (current.owner !== adoption.owner || current.snapshot !== adoption.snapshot))
            throw new Error('Lyra publication changed before adoption');
          if (!current && device !== adoption.owner) throw new Error('Prepare the selected Lyra owner first');
          const adoptionSource = await adoption.verify();
          // This journal entry is durable before systemctl can retire the
          // source. It grants no launch rights until publication is verified.
          if (state?.adoptionIntent) {
            if (JSON.stringify(state.adoptionIntent) !== JSON.stringify(adoption.intent))
              throw new Error('Lyra adoption differs from its verified intent');
          } else save({prepared:false, adoptionIntent:adoption.intent, adoptionSource});
        }
        await service({ prepare: true, adoption: Boolean(adoption) });
        await prepare(adoption);
        await credentials();
        const firstOwner = adoption?.owner || initialOwner;
        await runtimeReady(device === firstOwner ? 'source' : 'target');
        let record = await read();
        if (!record && device === firstOwner) record = await bootstrap();
        if (!record) throw new Error('Prepare the initial Lyra owner first');
        if (state?.epoch > record.epoch) throw new Error('Shared Lyra record is older than the local fence');
        if (grant()) { owned(record); reconcile(record); }
        if (!grant() && record.owner === device) {
          if (record.transfer || device !== firstOwner) throw new Error('Restore the device handover journal to recover this Lyra owner');
          await verify(record);
        }
        const preparedSnapshot = record.owner !== device
          ? await checkStandby?.([state?.releasedSnapshot, state?.preparedSnapshot, record.snapshot])
          : undefined;
        save({ prepared: true, owner: record.owner, epoch: record.epoch, revision: record.revision,
          preparedSnapshot });
      });
    },
    async tick() {
      if (busy || !grant() || !canPublish()) return;
      return exclusive(async () => {
        const retry = state.pending;
        if (!retry) save({ pending: true, snapshot: null });
        try {
          if (retry) await retryPending?.();
          // When Git is offline, queue a consistent capture using the last
          // locally confirmed epoch and revision. Git still compares both.
          const current = await read().catch(error => {
            if (!retryPending) throw error;
            return { owner: device, epoch: state.epoch, revision: state.revision };
          });
          owned(current);
          if (current.revision !== state.revision) { reconcile(current); return; }
          const record = await publish(current, snapshot => save({ snapshot }));
          save({ revision: record.revision, pending: false, error: '' });
        } catch (error) { save({ error: error.message }); throw error; }
      });
    },
    async preflight(role) {
      if (!ready()) throw new Error('Prepare Lyra on both devices first');
      await service();
      await repoReady();
      await credentials();
      await runtimeReady(role);
      if (role === 'source') await retryPending?.();
      const record = await read();
      if (role === 'source') { owned(record); reconcile(record); }
      else if (!record || record.owner === device) throw new Error('Lyra target cannot verify its source owner');
      else {
        const preparedSnapshot = await checkStandby?.([state.releasedSnapshot, state.preparedSnapshot, record.snapshot]);
        save({ preparedSnapshot });
      }
      return { revision: record.revision };
    },
    async publishFinal(base, move) {
      return exclusive(async () => {
        await service();
        let record = await read();
        // A release may have reached Git before the HTTP reply or local write.
        if (record?.transfer !== move.id || record.owner !== move.to) {
          owned(record);
          if (record.revision !== base) throw new Error('Lyra changed after peer preparation');
          record = await release(record, move);
        }
        save({ owner: record.owner, epoch: record.epoch, revision: record.revision, releasedSnapshot: record.snapshot, pending: false, error: '' });
        return { revision: record.revision };
      });
    },
    async receive(revision, move) {
      const record = await read();
      if (!ready() || record?.owner !== device || record.transfer !== move.id || record.revision !== revision)
        throw new Error('Lyra transfer does not match the shared release');
      await service();
      await credentials();
      await checkStandby?.([state.releasedSnapshot, state.preparedSnapshot, record.snapshot]);
      await restore(record);
      await runtimeReady('source');
    },
    async activate(move) {
      const record = await read();
      if (!ready() || record?.owner !== device || record.transfer !== move.id || record.revision !== move.revision)
        throw new Error('Cannot activate an unverified Lyra revision');
      if (!grant() || state.epoch !== record.epoch || state.revision !== record.revision) await verify(record);
      await service();
      await credentials();
      await runtimeReady('source');
      save({ owner: device, epoch: record.epoch, revision: record.revision, pending: false, error: '' });
    },
    async owner() {
      const record = await read();
      return record?.owner;
    },
  };
}
