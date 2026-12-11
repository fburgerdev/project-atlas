import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';

// Keep a failed local capture beside the clone. The journal always names an
// immutable complete capture. Retrying preserves its original CAS inputs.
export function publicationQueue({ directory, publish, status }) {
  const journal = path.join(directory,'pending.json');
  let chain = Promise.resolve();
  let timer;
  function serial(fn) {
    const result = chain.then(fn);
    chain = result.catch(() => {});
    return result;
  }
  async function load() {
    try { return JSON.parse(await fs.readFile(journal,'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  }
  async function retry() {
    const pending = await load();
    if (!pending) return null;
    status.localRevision = pending.revision;
    status.pending = true;
    if (pending.version !== 1 || !/^[a-f0-9-]{36}\.db$/.test(pending.capture))
      throw Error('Incompatible queued app publication');
    const capture = path.join(directory,pending.capture);
    try {
      const record = await publish({...pending,file:capture});
      status.publishedRevision = record.revision;
      status.error = null;
      await fs.unlink(journal);
      status.pending = false;
      await fs.rm(capture,{force:true});
      return record;
    } catch (error) {
      status.error = error.message;
      if (/Stale app|Incompatible|Invalid or credential|exceeds size/.test(error.message)) {
        await fs.unlink(journal);
        await fs.rm(capture,{force:true});
        status.pending = false;
      } else schedule();
      throw error;
    }
  }
  function schedule() {
    if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        serial(retry).catch(() => {});
      },60000);
      timer.unref();
    }
  }
  return {
    retry:() => serial(retry),
    publish:input => serial(async () => {
      if (input.app !== 'lyra' || (input.version ?? 1) !== 1 ||
          !Number.isSafeInteger(input.epoch) || !Number.isSafeInteger(input.revision))
        throw Error('Incompatible queued app publication');
      const old = await load();
      if (old && (old.epoch > input.epoch || (old.epoch === input.epoch && old.revision > input.revision)))
        throw Error('Stale app publication');
      if (old && old.epoch === input.epoch && old.revision === input.revision) {
        // The earlier capture owns this slot. A different capture needs the
        // next published revision, even if it arrived while we were offline.
        // Compare the immutable queued capture with the retry.
        const digest = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
        if (!/^[a-f0-9-]{36}\.db$/.test(old.capture)) throw Error('Incompatible queued app publication');
        const same = await digest(path.join(directory,old.capture)) === await digest(input.file);
        const record = await retry();
        if (same) return record;
        throw Error('Stale app capture. Capture again against revision '+record.revision);
      }
      await fs.mkdir(directory,{recursive:true,mode:0o700});
      const capture = randomUUID()+'.db';
      const snapshot = path.join(directory,capture);
      const handle = await fs.open(snapshot,'wx',0o600);
      try {
        await fs.copyFile(input.file,snapshot);
        await handle.sync();
      } finally { await handle.close(); }
      const pending = {version:1,app:input.app,owner:input.owner,epoch:input.epoch,revision:input.revision,capture};
      await fs.writeFile(journal+'.tmp',JSON.stringify(pending),{mode:0o600,flush:true});
      await fs.rename(journal+'.tmp',journal);
      if (old && /^[a-f0-9-]{36}\.db$/.test(old.capture)) await fs.rm(path.join(directory,old.capture),{force:true});
      return retry();
    })
  };
}
