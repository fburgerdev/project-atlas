// The entries, kept in one JSON file in Chronos's data folder. Writes go through a queue and land atomically.
import fs from 'node:fs/promises';
import path from 'node:path';
import { normalise } from './model.mjs';

export function createStore(dir) {
  const file = path.join(dir, 'entries.json');
  let entries = null;
  let chain = Promise.resolve();

  async function load() {
    if (entries) return entries;
    try { entries = JSON.parse(await fs.readFile(file, 'utf8')).entries || []; }
    catch (e) { if (e.code !== 'ENOENT') throw e; entries = []; }
    return entries;
  }
  async function save() {
    await fs.mkdir(dir, { recursive: true });
    const tmp = file + '.tmp';
    await fs.writeFile(tmp, JSON.stringify({ version: 1, entries }, null, 1));
    await fs.rename(tmp, file);
  }
  // Runs fn on the loaded list, one change at a time, and saves afterwards.
  const change = (fn) => (chain = chain.then(async () => { await load(); const r = await fn(entries); await save(); return r; }));
  // Keep the queue alive after a failed change.
  const guarded = (fn) => { const p = change(fn); chain = p.catch(() => {}); return p; };

  return {
    file,
    all: async () => [...(await load())],
    get: async (id) => (await load()).find((e) => e.id === id) || null,
    add: (input) => guarded((list) => { const e = normalise({ ...input, id: undefined }); list.push(e); return e; }),
    update: (id, input) => guarded((list) => {
      const i = list.findIndex((e) => e.id === id);
      if (i < 0) return null;
      list[i] = normalise({ ...input, id }, list[i]);
      return list[i];
    }),
    remove: (id) => guarded((list) => { const i = list.findIndex((e) => e.id === id); if (i < 0) return false; list.splice(i, 1); return true; }),
    // Adds or refreshes entries that came from Google, matched by their Google id. Keeps what Florian added in Chronos (project, kind).
    upsertGoogle: (items) => guarded((list) => {
      let added = 0, updated = 0, skipped = 0;
      for (const item of items) {
        const gid = item.source?.google;
        const i = gid ? list.findIndex((e) => e.source?.google === gid) : -1;
        try {
          if (i < 0) { list.push(normalise(item)); added++; }
          else {
            const keep = { project: list[i].project, kind: list[i].kind };
            list[i] = normalise({ ...item, ...keep, id: list[i].id }, list[i]);
            updated++;
          }
        } catch { skipped++; }
      }
      return { added, updated, skipped };
    }),
  };
}
