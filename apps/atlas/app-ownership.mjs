import { supportsTransferData } from './transfer-contracts.mjs';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Called only on the explicitly paired existing data-home owner, before the
// first director grant. Ambiguous installs need an explicit assignment.
export function initialAppOwners(registry, records, assigned = {}) {
  const owners = Object.create(null);
  for (const app of registry.apps) {
    const name = /^apps\/([a-z0-9-]+)$/.exec(app.path)?.[1] || app.id;
    if (name === 'atlas' || name === 'lyra') continue;
    const transfer = records[name];
    if (transfer) {
      if (!['here', 'away'].includes(transfer.phase))
        throw new Error('Complete the ' + name + ' handover before initializing ownership');
      owners[name] = transfer.to;
    } else {
      const devices = [...new Set((app.installs || []).filter(i => !i.prepared).map(i => i.device))];
      if (devices.length === 1) owners[name] = devices[0];
    }
    if (Object.hasOwn(assigned, name)) {
      if (transfer && assigned[name] !== transfer.to) throw new Error('Assignment conflicts with completed handover');
      owners[name] = assigned[name];
    }
  }
  return owners;
}

// readOwners must query the live director. compareAndMove must durably
// compare the source and commit the transfer ID once at that director.
export function appOwnership({ device, readOwners, compareAndMove }) {
  async function verifyOwner(record) {
    const owner = (await readOwners())[record.app];
    if (owner !== record.from && !(record.phase === 'starting' && owner === record.to))
      throw new Error('Director ownership disagrees with the transfer. Reconnect and check the recorded owner.');
  }
  async function canLaunch(app, record, activating) {
    if (!supportsTransferData(app)) return true;
    const owner = (await readOwners())[app], here = await device();
    if (owner === here) return true;
    // Both journals have already fenced the source; only the receiver of
    // that transfer can start briefly to prove health before route commit.
    return !!(activating && record?.phase === 'starting' && record.to === here && owner === record.from);
  }
  return { canLaunch, verifyOwner, publishOwner: record => compareAndMove({
    app: record.app, from: record.from, to: record.to, id: record.id,
  }) };
}
// Keep this file under the director's checkpointed Atlas data. Only the
// active director calls these methods, inside its work/drain boundary.
export function appOwnerLedger(file) {
  const identifier = /^[a-z0-9][a-z0-9-]{0,80}$/;
  const valid = value => typeof value === 'string' && identifier.test(value) && !Object.hasOwn(Object.prototype, value);
  const load = () => JSON.parse(readFileSync(file, 'utf8'));
  function save(state) {
    const fd = openSync(file + '.tmp', 'w', 0o600);
    try { writeFileSync(fd, JSON.stringify(state)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(file + '.tmp', file);
    if (process.platform !== 'win32') {
      const dir = openSync(path.dirname(file), 'r');
      try { fsyncSync(dir); } finally { closeSync(dir); }
    }
  }
  return {
    initialize(owners) {
      if (existsSync(file)) return;
      if (!Object.entries(owners).every(([app, device]) => valid(app) && valid(device)))
        throw new Error('Invalid initial app ownership');
      save({ revision: 1, owners, receipts: {} });
    },
    snapshot: load,
    install(app, device) {
      if (!valid(app) || !valid(device)) throw new Error('Invalid app installation');
      const state = load();
      if (state.owners[app] === device) return state.revision;
      if (Object.hasOwn(state.owners, app)) throw new Error('Use handover to change the active device');
      state.owners[app] = device;
      save({ ...state, revision: state.revision + 1 });
      return state.revision + 1;
    },
    move({ app, from, to, id }) {
      if (![app, from, to].every(valid) || from === to || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
        throw new Error('Invalid app owner transfer');
      const state = load();
      const receipt = state.receipts[id];
      if (receipt) {
        if (receipt.app !== app || receipt.from !== from || receipt.to !== to || state.owners[app] !== to)
          throw new Error('App ownership transfer has expired');
        return state.revision;
      }
      if (state.owners[app] !== from) throw new Error('App source no longer owns this app');
      state.owners[app] = to;
      state.receipts[id] = { app, from, to };
      save({ ...state, revision: state.revision + 1 });
      return state.revision + 1;
    },
  };
}

