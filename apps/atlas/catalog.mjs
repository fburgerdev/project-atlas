import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const repo = 'fburgerdev/project-atlas';

export async function discoverCatalog(appsDir, log = () => {}) {
  let folders;
  try { folders = await readdir(appsDir, { withFileTypes: true }); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
  const entries = [];
  for (const folder of folders.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!folder.isDirectory() || !/^[a-z0-9][a-z0-9-]*$/.test(folder.name)) continue;
    try {
      const m = JSON.parse(await readFile(path.join(appsDir, folder.name, 'atlas.json'), 'utf8'));
      if (m?.atlas !== 1 || typeof m.name !== 'string' || !m.name.trim()) continue;
      entries.push({ id: folder.name, name: m.name.trim(), about: typeof m.about === 'string' ? m.about : '',
        repo, path: 'apps/' + folder.name, requires: [], optional: [], installs: [] });
    } catch (error) {
      if (error.code !== 'ENOENT') log('catalog:', folder.name, error.message);
    }
  }
  return entries;
}

// Existing rows own their ID, metadata and installs. A manifest is identified by its source path.
export function addMissingApps(registry, entries) {
  let changed = false;
  for (const entry of entries) {
    if (registry.apps.some(app => app.path === entry.path && (!app.repo || app.repo === repo))) continue;
    const existing = registry.apps.find(app => app.id === entry.id && !app.path && app.repo === repo);
    if (existing) {
      existing.path = entry.path;
      changed = true;
      continue;
    }
    let id = entry.id;
    let suffix = 2;
    while (registry.apps.some(app => app.id === id)) id = entry.id + '-' + suffix++;
    registry.apps.push({ ...entry, id });
    changed = true;
  }
  return changed;
}
