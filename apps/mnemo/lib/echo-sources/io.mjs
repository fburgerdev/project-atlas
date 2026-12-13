import fs from 'node:fs/promises';
import path from 'node:path';

// Follow only the expected directories inside the data checkout. A linked file or
// directory is not a publication, even if its name looks like one.
export function reader(root, { paired = false } = {}) {
  const relative = value => paired ? value.replace(/^apps(?=\/|$)/, 'paired-apps') : value;
  const inspected = new Map();
  async function stat(rel) {
    if (!rel) return { isDirectory: () => true };
    if (!inspected.has(rel)) inspected.set(rel, inspect(rel));
    return inspected.get(rel);
  }
  async function inspect(rel) {
    const parent = rel.split('/').slice(0, -1).join('/');
    if (!(await stat(parent))?.isDirectory()) return null;
    try { return await fs.lstat(path.join(root, rel)); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  async function text(rel) {
    rel = relative(rel);
    if (!(await stat(rel))?.isFile()) return null;
    return fs.readFile(path.join(root, rel), 'utf8');
  }
  return {
    text,
    async json(rel) {
      const raw = await text(rel);
      return raw === null ? null : JSON.parse(raw);
    },
    async names(rel, directories = false) {
      rel = relative(rel);
      if (!(await stat(rel))?.isDirectory()) return [];
      const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
      return entries.filter(e => directories ? e.isDirectory() : e.isFile()).map(e => e.name).sort();
    },
  };
}

export function date(value) {
  if (!value) return '';
  const time = new Date(value);
  return Number.isNaN(+time) ? '' : time.toISOString();
}
