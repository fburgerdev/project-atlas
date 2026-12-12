import path from 'node:path';
import { lyraPeer } from './lyra-peer.mjs';
import { lyraShared } from './lyra-shared.mjs';
import { verifyAdoptionPair } from './lyra-adoption.mjs';

// The Lyra recipe owns the SQLite schema and the private login file. Load it
// only for an enrolled device so a standalone Atlas can still run by itself.
export function createLyraIntegration({ file, api, runtime, atlasDir, device, legacy, backup,
  service, runtimeReady, canPublish, repoReady, initialOwner, standalone, recipe = () => import('../lyra/server/handover.js') }) {
  let publication;
  const shared = async () => {
    if (!api) throw new Error('Configure a Lyra data home');
    return publication ??= lyraShared({ api, device, runtime, atlasDir, recipe });
  };
  async function verifyCredentials() {
    const { checkLyraCredentials, restoreLyraCredentials } = await recipe();
    try { checkLyraCredentials(runtime); }
    catch (error) {
      if (!backup) throw error;
      restoreLyraCredentials(runtime, backup);
    }
  }
  const peer = lyraPeer({
    file, device, initialOwner, runtimeReady, repoReady, canPublish, credentials: verifyCredentials,
    async service(options) {
      if (options?.prepare && !options.adoption && standalone && await standalone())
        throw new Error('Use Adopt existing Lyra to verify both devices before stopping the standalone service');
      return service(options);
    },
    async prepare(adoption) {
      await runtimeReady();
      const storage = await recipe();
      if (adoption) {
        await verifyLibraries(adoption);
        if (adoption.owner !== device) {
          storage.prepareLyraStandby([legacy].flat().filter(Boolean), runtime, adoption.snapshot, backup);
          return;
        }
      }
      storage.migrateLyra(legacy, runtime);
    },
    read: async () => (await shared()).read(),
    verify: async record => (await shared()).verify(record),
    checkStandby: async accepted => (await shared()).checkStandby(accepted),
    bootstrap: async () => (await shared()).bootstrap(),
    publish: async (expected, remember) => (await shared()).publish(expected, remember),
    retryPending: () => api?.retryPending(),
    release: async (expected, move) => (await shared()).release(expected, move),
    restore: async expected => (await shared()).restore(expected),
  });
  async function localEvidence(checkLogin) {
    const storage = await recipe();
    const dirs = [...new Set([runtime, ...[legacy].flat()].filter(Boolean))];
    const libraries = dirs.map(dir => storage.inspectLyraLibrary(dir, {checkLogin}));
    const snapshots = [...new Set(libraries.map(row => row.snapshot).filter(Boolean))];
    if (snapshots.length > 1) throw new Error('Competing local Lyra libraries require reconciliation');
    if (checkLogin && !libraries.some(row => row.login) && !(backup && storage.checkLyraCredentials(backup)))
      throw new Error('Restore the local Spotify login before adoption');
    return snapshots[0] || null;
  }
  async function verifyLibraries(adoption) {
    if ((await localEvidence(true)) !== adoption.localSnapshot ||
        (adoption.owner === device && adoption.snapshot !== adoption.localSnapshot))
      throw new Error('Lyra library changed since inspection');
  }
  return {
    ...peer,
    async inspectAdoption({checkLogin = false, devices} = {}) {
      await repoReady();
      if (!standalone) throw new Error('Standalone process verifier required');
      const process = await standalone();
      const journal = peer.status();
      const snapshot = journal.prepared ? (await recipe()).inspectLyraLibrary(runtime, {checkLogin}).snapshot : await localEvidence(checkLogin);
      if (process && process.snapshot !== snapshot) throw new Error('Running Lyra library changed');
      const record = await (await shared()).read();
      if (devices && record && !devices.includes(record.owner))
        throw new Error(record.owner + ': published Lyra owner outside the selected pair');
      if (journal.prepared && (!record || record.owner !== journal.owner || record.epoch !== journal.epoch))
        throw new Error('Resolve the existing Lyra grant before adoption');
      if (journal.prepared) {
        if (checkLogin) (await recipe()).checkLyraCredentials(runtime);
        await peer.verifyStandby(record);
        if (process) throw new Error('Standalone process is running beside a prepared Lyra peer');
      }
      return { device, verified:true, snapshot, standalone:Boolean(process), owner:record?.owner || null,
        sourceProcess:process ? [process.unit, process.pid || null] : null,
        published:record && [record.owner,record.epoch,record.revision,record.snapshot],
        prepared:journal.prepared, intent:peer.adoptionIntent() };
    },
    async adopt({ devices, owner, snapshot, localSnapshot, sourceProcess, intent }) {
      verifyAdoptionPair(devices, device, devices?.find(id => id !== device), intent);
      if (!intent || intent.owner !== owner || intent.snapshot !== snapshot ||
          !intent.libraries?.some(row => row.device === device && row.snapshot === localSnapshot))
        throw new Error('Missing verified Lyra adoption intent');
      return peer.prepare({ owner, snapshot, localSnapshot, intent, verify: async () => {
        if (!standalone) throw new Error('Standalone process verifier required');
        const process = await standalone();
        if (JSON.stringify(process ? [process.unit, process.pid || null] : null) !== JSON.stringify(sourceProcess))
          throw new Error('Standalone Lyra process changed since inspection');
        await verifyLibraries({owner, snapshot, localSnapshot});
      } });
    },
    runtimeEnv: () => ({ ATLAS_DATA: atlasDir, MUSIC_DATA: path.resolve(runtime) }),
    async verifyLogin() { (await recipe()).checkLyraCredentials(runtime); },
  };
}
