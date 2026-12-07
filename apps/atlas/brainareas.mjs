// The brain's areas, for apps that mirror them (Odysseus spaces). Read from the vault's copy in the
// data repo, `apps/mnemo/Core/Areas/*.md`; the order is that of the headings in `Core/Projects/Projects
// Index.md`, areas missing there after it, by name. Until Mnemo answers this itself.
import { promises as fs } from 'node:fs';
import path from 'node:path';

export async function readAreas(dataDir) {
  const core = path.join(dataDir, 'apps', 'mnemo', 'Core');
  let files;
  try { files = (await fs.readdir(path.join(core, 'Areas'))).filter((f) => f.endsWith('.md')); } catch { return null; }
  const areas = [];
  for (const f of files) {
    const name = f.slice(0, -3);
    const text = await fs.readFile(path.join(core, 'Areas', f), 'utf8').catch(() => '');
    const goal = /^goal:\s*(.+)$/m.exec(text);
    areas.push({ name, goal: goal ? goal[1].trim() : '' });
  }
  let order = [];
  try {
    const index = await fs.readFile(path.join(core, 'Projects', 'Projects Index.md'), 'utf8');
    order = [...index.matchAll(/^##\s+\[\[([^\]|]+)/gm)].map((m) => m[1].trim());
  } catch {}
  const rank = (n) => { const i = order.indexOf(n); return i < 0 ? order.length : i; };
  return areas.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}
