import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as brain from './brain.js';
import * as repos from './repos.js';
import { digest } from './chronos.js';
import { dateDMY } from './util.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
export async function writeCalendar({ beforeHash, text } = {}, config) {
  if (!/^[\da-f]{64}$/.test(beforeHash) || typeof text !== 'string') throw fail(400, 'Expected beforeHash and calendar text');
  if (!brain.brainStatus().ready) throw fail(503, 'Vault is unavailable');
  const vault = repos.vaultRepo(config.brainRepo);
  const job = repos.jobHolder('Chronos ' + randomUUID());
  if (vault && !await repos.acquire(vault, job, { wait: false })) throw fail(503, 'Vault writer is busy');
  try {
    if (brain.brainStatus().writing) throw fail(503, 'Vault writer is busy');
    return await brain.withWriter('Chronos', async () => {
      await brain.pullForWriting({ publishPending: true, holderId: vault && job });
      const file = path.join(brain.brainDir(), brain.corePath('Calendar.md'));
      const before = await fs.readFile(file, 'utf8').catch(err => { if (err.code === 'ENOENT') return ''; throw err; });
      if (digest(before) !== beforeHash) throw fail(409, 'Calendar changed since Chronos read it');
      if (before === text) return { unchanged: true };
      try {
        const tmp = file + '.' + randomUUID();
        await fs.writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
        await fs.rename(tmp, file);
        const result = await brain.commitAndPush({ subject: 'thinking: Chronos calendar, ' + dateDMY(), body: '', holderId: vault && job });
        if (!result?.pushed) throw fail(503, 'Calendar publication pending');
        if (result.redacted.length) throw fail(409, 'Vault redaction changed the submitted calendar');
        return { commit: result.commit };
      } catch (err) {
        await brain.discardChanges(vault && job);
        throw err;
      }
    });
  } finally { if (vault) repos.release(vault, job); }
}
