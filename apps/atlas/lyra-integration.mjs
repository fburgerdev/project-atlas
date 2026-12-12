import path from 'node:path';
import { lyraPeer } from './lyra-peer.mjs';
import { lyraShared } from './lyra-shared.mjs';

// The Lyra recipe owns the SQLite schema and the private login file. Load it
// only for an enrolled device so a standalone Atlas can still run by itself.
export function createLyraIntegration({ file, api, runtime, atlasDir, device, legacy, backup,
  service, runtimeReady, canPublish, repoReady, initialOwner, recipe = () => import('../lyra/server/handover.js') }) {
  let publication;
  const shared = async () => {
    if (!api || !initialOwner) throw new Error('Configure a data home and initial Lyra owner');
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
    file, device, initialOwner, service, runtimeReady, repoReady, canPublish, credentials: verifyCredentials,
    async prepare() {
      await runtimeReady();
      (await recipe()).migrateLyra(legacy, runtime);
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
  return {
    ...peer,
    runtimeEnv: () => ({ ATLAS_DATA: atlasDir, MUSIC_DATA: path.resolve(runtime) }),
    async verifyLogin() { (await recipe()).checkLyraCredentials(runtime); },
  };
}
