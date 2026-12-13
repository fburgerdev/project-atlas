import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export async function verifyLyraWriteAccess(dir) {
  const options = { cwd: dir, windowsHide: true, timeout: 30000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' } };
  const git = args => exec('git', ['-c', 'credential.interactive=false', ...args], options);
  try {
    const result = await git(['ls-remote', '--refs', 'origin', 'refs/heads/main']);
    const head = result.stdout.split('\t')[0];
    if (!/^[a-f0-9]{40}$/.test(head)) throw new Error('Missing shared main');
    await git(['fetch', '--no-tags', '--no-write-fetch-head', 'origin', head]);
    await git(['push', '--dry-run', '--no-verify', '--force-with-lease=refs/heads/main:' + head, 'origin', head + ':refs/heads/main']);
  } catch { throw new Error('Lyra requires working write credentials for shared main'); }
}

// Convert only the recipe's portable rows to a closed SQLite file. The
// publication API stages that file in its own index and compares owner,
// epoch and numeric revision together on shared main.
export function lyraShared({ api, runtime, atlasDir, device, recipe }) {
  const normal = record => record && { ...record, transfer: record.transferId };
  const app = 'lyra';
  const blob = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  async function staged(fn) {
    const dir = await fs.mkdtemp(path.join(atlasDir, '.lyra-capture-'));
    try { return await fn(dir, path.join(dir, 'music.db')); }
    finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
  }
  async function capture(fn) {
    const { captureLyra, validateLyra } = await recipe();
    return staged(async (dir, file) => {
      const files = captureLyra(runtime);
      if (!files['music.db']) throw new Error('No Lyra database to publish');
      validateLyra(files);
      const bytes = Buffer.from(files['music.db'], 'base64');
      await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
      return normal(await fn(file, bytes));
    });
  }
  // A retry can find the SQLite restore complete but the local grant still
  // pending. Compare against the exact released blob before granting launch.
  async function releasedFiles(expected) {
    return staged(async (dir, file) => {
      const record = await api.restore({ app, revision: expected.revision, file });
      if (record.owner !== expected.owner || record.epoch !== expected.epoch ||
          record.revision !== expected.revision || record.snapshot !== expected.snapshot ||
          record.transferId !== expected.transferId)
        throw new Error('Shared Lyra release changed before restore');
      const bytes = await fs.readFile(file);
      if (blob(bytes) !== record.snapshot) throw new Error('Fetched Lyra bytes disagree with the release');
      return { 'music.db': bytes.toString('base64') };
    });
  }
  return {
    read: async () => normal(await api.read(app)),
    async checkStandby(accepted) {
      const files = (await recipe()).captureLyra(runtime);
      const snapshot = files['music.db'] && blob(Buffer.from(files['music.db'], 'base64'));
      if (snapshot && !accepted.includes(snapshot)) {
        const record = await api.read(app);
        if (!record?.snapshot || !accepted.includes(record.snapshot) ||
            !(await recipe()).sameLyraSnapshot(files, await releasedFiles(record)))
          throw new Error('Competing Lyra database in ' + runtime + '. Reconcile its data before handover');
      }
      return snapshot;
    },
    async verify(record) {
      const files = (await recipe()).captureLyra(runtime);
      if (!files['music.db'] || (blob(Buffer.from(files['music.db'], 'base64')) !== record.snapshot &&
          !(await recipe()).sameLyraSnapshot(files, await releasedFiles(record))))
        throw new Error('Local Lyra runtime disagrees with the verified publication');
    },
    bootstrap: () => capture(file => api.bootstrap({ app, owner: device, file })),
    publish: (expected, remember) => capture(async (file, bytes) => {
      remember(blob(bytes));
      return api.publish({ app, owner: device, epoch: expected.epoch, revision: expected.revision, file });
    }),
    release: (expected, move) => capture(file => api.release({ app, owner: device,
      epoch: expected.epoch, revision: expected.revision, file, to: move.to, transferId: move.id })),
    async restore(expected) {
      if (expected.owner !== device) throw new Error('Shared Lyra release changed before restore');
      const { captureLyra, restoreLyra, sameLyraSnapshot } = await recipe();
      const files = await releasedFiles(expected);
      restoreLyra(runtime, files);
      if (!sameLyraSnapshot(captureLyra(runtime), files)) throw new Error('Restored Lyra data disagrees with publication');
    },
  };
}
