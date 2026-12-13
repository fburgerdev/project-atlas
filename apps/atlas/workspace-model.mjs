import path from 'node:path';
import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';

const valid = name => ['', 'codex', 'claude'].includes(name);
function read(file) {
  try {
    const { provider } = JSON.parse(readFileSync(file, 'utf8'));
    if (!valid(provider)) throw new Error('Invalid model selection');
    return provider;
  } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
}
function write(file, provider) {
  if (!valid(provider)) throw new Error('Unknown workspace AI');
  if (read(file) === provider) return;
  mkdirSync(path.dirname(file), { recursive:true });
  writeFileSync(file + '.tmp', JSON.stringify({ provider }) + '\n', { mode:0o600, flush:true });
  renameSync(file + '.tmp', file);
}

// Only the Director edits the checkpoint. Workers read a local projection,
// including during a temporary disconnect. A stale response cannot undo a write.
export function workspaceModel({ data, authority, director, owner, request }) {
  const file = path.join(data, 'workspace-model.json');
  let serial = Promise.resolve();
  function receive(msg) {
    return director.run(() => {
      if (Object.hasOwn(msg,'provider')) write(authority, msg.provider);
      const provider = read(authority);
      write(file, provider);
      return { provider };
    });
  }
  function sync(msg = {}) {
    const task = serial.then(async () => {
      if (director.status().active) return receive(msg);
      const peer = await owner();
      if (!peer || peer === director.status().device) throw new Error('Workspace AI needs the Director');
      const result = await request(peer,'workspace-model',msg);
      write(file, result.provider);
      return result;
    });
    serial = task.catch(() => {});
    return task;
  }
  return { file, sync, receive };
}
