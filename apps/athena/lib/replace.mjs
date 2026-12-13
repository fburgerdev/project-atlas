import { renameSync } from 'node:fs';

// On Windows an overlapping reader can temporarily block replacement.
// Keep the original in place, and the same transaction exclusive, until
// the rename succeeds or the error is returned to the caller.
export function replaceSnapshot(file, rename = renameSync, platform = process.platform) {
  for (let attempt = 0; ; attempt++) {
    try { return rename(file + '.tmp', file); }
    catch (error) {
      if (platform !== 'win32' || !['EPERM','EBUSY','EACCES'].includes(error.code) || attempt >= 5) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10 * 2 ** attempt);
    }
  }
}
