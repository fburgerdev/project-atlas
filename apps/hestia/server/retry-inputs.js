import fs from 'node:fs/promises';
import path from 'node:path';

// A saved batch pins the original messages, notes and provider checkpoints.
// Keep that snapshot intact. Only omit verified synthetic inputs on retry.
export async function retryInputs(batch, dir, runDir, isSample) {
  const skip = new Set();
  const changed = batch.changed.filter(({thread}, i) => {
    if (thread.title !== 'Upload' || !isSample(thread)) return true;
    const n = String(i + 1).padStart(2, '0');
    skip.add('Thread ' + n + ' Upload.md');
    skip.add(n + ' files');
    return false;
  });
  if (!skip.size) return {batch, dir};
  const copy = path.join(runDir, 'retry-inputs');
  const material = batch.material.flatMap(line => {
    if (!/^- \d+ thread files? \(/.test(line)) return [line];
    return changed.length ? [line.replace(/^- \d+ thread files?/, '- ' + changed.length + ' thread file' + (changed.length === 1 ? '' : 's'))] : [];
  });
  await fs.cp(dir, copy, {recursive:true, force:false, errorOnExist:true, filter:async file => {
    const rel = path.relative(dir, file);
    if (rel === 'batch.json' || skip.has(rel)) return false;
    const stat = await fs.lstat(file);
    if (!stat.isFile() && !stat.isDirectory()) throw Error('Unexpected link in saved batch');
    return true;
  }});
  const filtered = {...batch, changed, material};
  await fs.writeFile(path.join(copy,'batch.json'),JSON.stringify(filtered),{flag:'wx',mode:0o600});
  return {batch:filtered, dir:copy};
}
