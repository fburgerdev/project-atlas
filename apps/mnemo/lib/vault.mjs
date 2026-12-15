// The vault, read: every Markdown note in memory, kept fresh by stat-ing the files, never by
// git. Mnemo only reads (docs/mnemo.md): writing, leases and commits are Atlas's and Hestia's.
//
//   createVault(dir) → { refresh, note, resolve, search, backlinks, context, list, stats }
//
// A note: { path, name, layer, title, fields, links, text }. `layer` is the top folder
// (Core, Threads, Archive, Work, Agent, Artifacts, Files, or '' for the root).
import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['.git', '.obsidian', '.github', 'node_modules']);
const MAX_FILE = 2_000_000; // bytes: a bigger .md is listed but not read
const FRESH_MS = 3000; // how long a scan is trusted before the files are stat-ed again
const LAYER_WEIGHT = { Core: 3, Agent: 2, Work: 2, Threads: 1, Archive: 1, Artifacts: 1, Files: 1, '': 1 };

const toPosix = (p) => p.split(path.sep).join('/');

// Lower case, accents off, ß as ss: "Schöne Grüße" matches "schone grusse" and the other way round.
export function fold(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss').toLowerCase();
}

// The query's terms: words, or "a phrase in quotes".
export function terms(q) {
  const out = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(q || '')))) {
    const t = fold((m[1] ?? m[2]).trim());
    if (t) out.push(t);
  }
  return out;
}

// The field lines at the top of a note ("Status: active", "goal: …", "Left off: …"), before
// the first heading. Keys keep their case; looked up case-insensitively by `field`.
export function parseFields(text) {
  const fields = {};
  for (const line of text.split(/\r?\n/).slice(0, 40)) {
    if (/^#{1,6}\s/.test(line)) break;
    const m = /^(?:-\s+)?(?:\*\*)?([A-Za-z][\w '-]{0,30}?)(?:\*\*)?:\s+(.+)$/.exec(line);
    if (m && !/^https?$/i.test(m[1])) fields[m[1].trim()] = m[2].trim();
  }
  return fields;
}

export function field(fields, key) {
  const k = Object.keys(fields).find((f) => f.toLowerCase() === key.toLowerCase());
  return k ? fields[k] : undefined;
}

export function parseLinks(text) {
  const out = [];
  const re = /\[\[([^\]\n]+)\]\]/g;
  let m;
  while ((m = re.exec(text))) {
    const [target, alias] = m[1].split('|');
    out.push({ target: target.split('#')[0].trim(), alias: (alias || '').trim(), line: text.slice(0, m.index).split('\n').length });
  }
  return out;
}

// A thread file's header: its id, its project and when it was last written in.
export function threadHeader(text) {
  const head = text.slice(0, 1500);
  const id = /^Thread:\s*(\S+)\s*$/m.exec(head)?.[1];
  if (!id) return null;
  const project = (/^Project:\s*(.*)$/m.exec(head)?.[1] || '').replace(/^\[\[|\]\]$/g, '').trim();
  const when = /^Last message:\s*(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})/m.exec(head);
  return {
    id,
    project: /^none$/i.test(project) ? '' : project,
    last: when ? new Date(Number(when[3]), Number(when[2]) - 1, Number(when[1]), Number(when[4]), Number(when[5])).getTime() : 0,
  };
}

// Projects Index: "## Area" headings with [[Project]] lines under them → Map(project → area).
export function parseProjectsIndex(text) {
  const map = new Map();
  let area = '';
  for (const line of text.split(/\r?\n/)) {
    const h = /^#{2,3}\s+(.*)$/.exec(line);
    if (h) { area = h[1].replace(/\[\[|\]\]/g, '').trim(); continue; }
    for (const l of parseLinks(line)) if (area && !map.has(l.target.split('/').pop())) map.set(l.target.split('/').pop(), area);
  }
  return map;
}

export function createVault(dir, { now = () => Date.now(), coreOnly = false } = {}) {
  const root = path.resolve(dir);
  let notes = new Map(); // path → note
  let stamps = new Map(); // path → "mtime:size"
  let byName = new Map(); // folded base name → path (Core first, Threads never)
  let byThread = new Map(); // thread id → path
  let reverse = null; // path → [{ from, line }], built on first use
  let scannedAt = 0;
  let version = 0;

  function walk(abs, rel, out) {
    let entries = [];
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (coreOnly && !rel && e.name !== 'Core') continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(path.join(abs, e.name), rel ? `${rel}/${e.name}` : e.name, out);
      } else if (e.isFile() && /\.md$/i.test(e.name)) {
        out.push(rel ? `${rel}/${e.name}` : e.name);
      }
    }
  }

  function load(rel) {
    const full = path.join(root, rel);
    let st;
    try { st = fs.statSync(full); } catch { return null; }
    const stamp = `${st.mtimeMs}:${st.size}`;
    if (stamps.get(rel) === stamp && notes.has(rel)) return notes.get(rel);
    const text = st.size > MAX_FILE ? '' : fs.readFileSync(full, 'utf8');
    const name = rel.split('/').pop().replace(/\.md$/i, '');
    const layer = rel.includes('/') ? rel.split('/')[0] : '';
    const note = {
      path: rel,
      modified: st.mtimeMs,
      name,
      layer,
      title: (/^#\s+(.+)$/m.exec(text)?.[1] || name).trim(),
      fields: parseFields(text),
      links: parseLinks(text),
      text,
      folded: fold(text),
      thread: layer === 'Threads' ? threadHeader(text) : null,
    };
    stamps.set(rel, stamp);
    return note;
  }

  function refresh({ force = false } = {}) {
    if (!force && now() - scannedAt < FRESH_MS) return false;
    scannedAt = now();
    const found = [];
    walk(root, '', found);
    const next = new Map();
    let changed = found.length !== notes.size;
    for (const rel of found) {
      const before = notes.get(rel);
      const n = load(rel);
      if (!n) continue;
      if (n !== before) changed = true;
      next.set(rel, n);
    }
    for (const rel of stamps.keys()) if (!next.has(rel)) stamps.delete(rel);
    if (!changed) return false;
    notes = next;
    // Name lookup the way Obsidian resolves [[Name]]: the current notes (Core) win over
    // everything else of the same name; a thread's file never stands in for a note.
    byName = new Map();
    byThread = new Map();
    const order = [...notes.values()].sort((a, b) => (a.layer === 'Core' ? 0 : 1) - (b.layer === 'Core' ? 0 : 1) || a.path.localeCompare(b.path));
    for (const n of order) {
      if (n.thread) { byThread.set(n.thread.id, n.path); continue; }
      const key = fold(n.name);
      if (!byName.has(key)) byName.set(key, n.path);
    }
    reverse = null;
    version += 1;
    return true;
  }

  const ready = () => refresh();

  // A link target ("Next Actions", "Core/Areas/KStW", "Threads/<id>") → a note's path, or null.
  function resolve(target) {
    ready();
    const clean = String(target || '').split('#')[0].split('|')[0].trim().replace(/^\/+/, '');
    if (!clean || clean.split('/').includes('..')) return null;
    for (const c of [clean, `${clean}.md`]) if (notes.has(c)) return c;
    const t = /^Threads\/([a-z0-9]+)$/.exec(clean);
    if (t && byThread.has(t[1])) return byThread.get(t[1]);
    return byName.get(fold(clean.split('/').pop().replace(/\.md$/i, ''))) || null;
  }

  function note(rel) {
    ready();
    const p = notes.has(rel) ? rel : resolve(rel);
    const n = p && notes.get(p);
    if (!n) return null;
    return {
      path: n.path, name: n.name, layer: n.layer, title: n.title, fields: n.fields, text: n.text,
      links: n.links.map((l) => ({ ...l, path: resolve(l.target) })),
      thread: n.thread,
    };
  }

  function snippet(n, ts) {
    const lines = n.text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const f = fold(lines[i]);
      if (ts.some((t) => f.includes(t))) {
        const s = lines[i].trim();
        const at = Math.max(0, fold(s).indexOf(ts.find((t) => fold(s).includes(t))) - 60);
        return { line: i + 1, text: (at ? '…' : '') + s.slice(at, at + 220) + (s.length > at + 220 ? '…' : '') };
      }
    }
    return { line: 1, text: n.title };
  }

  const count = (hay, t) => { let c = 0, i = -1; while ((i = hay.indexOf(t, i + 1)) !== -1 && c < 20) c += 1; return c; };

  // Every term must occur. Ranked by hits (capped per term), a hit in the title or the name
  // counting more, and by layer (Core first). `in` limits to layers.
  function search(q, { layers = [], limit = 30 } = {}) {
    ready();
    const ts = terms(q);
    if (!ts.length) return [];
    const want = new Set(layers.filter(Boolean));
    const hits = [];
    for (const n of notes.values()) {
      if (want.size && !want.has(n.layer || '(root)')) continue;
      const title = fold(`${n.name} ${n.title}`);
      let score = 0;
      let all = true;
      for (const t of ts) {
        const c = count(n.folded, t) + (title.includes(t) ? 1 : 0);
        if (!c) { all = false; break; }
        score += Math.min(c, 10) + (title.includes(t) ? 8 : 0);
      }
      if (!all) continue;
      score *= LAYER_WEIGHT[n.layer] ?? 1;
      hits.push({ path: n.path, title: n.title, layer: n.layer, score, ...(n.thread ? { last: n.thread.last } : {}), snippet: snippet(n, ts) });
    }
    hits.sort((a, b) => b.score - a.score || (b.last || 0) - (a.last || 0) || a.path.localeCompare(b.path));
    return hits.slice(0, Math.max(1, Math.min(200, limit)));
  }

  function backlinks(target) {
    ready();
    const p = notes.has(target) ? target : resolve(target);
    if (!p) return null;
    if (!reverse) {
      reverse = new Map();
      for (const n of notes.values()) {
        const seen = new Set();
        for (const l of n.links) {
          const to = resolve(l.target);
          if (!to || to === n.path || seen.has(to)) continue;
          seen.add(to);
          if (!reverse.has(to)) reverse.set(to, []);
          const line = n.text.split(/\r?\n/)[l.line - 1] || '';
          reverse.get(to).push({ path: n.path, title: n.title, layer: n.layer, line: l.line, text: line.trim().slice(0, 220) });
        }
      }
    }
    const list = (reverse.get(p) || []).slice();
    list.sort((a, b) => (LAYER_WEIGHT[b.layer] ?? 1) - (LAYER_WEIGHT[a.layer] ?? 1) || a.path.localeCompare(b.path));
    return { path: p, backlinks: list };
  }

  // What a thread on a project starts from: the project's note with its field lines and
  // `Left off:`, its area, and the last thread on it (other than `except`).
  function context(project, { except = '' } = {}) {
    ready();
    const name = String(project || '').trim();
    if (!name) return null;
    const p = [`Core/Projects/${name}.md`, `Core/Areas/${name}.md`].find((c) => notes.has(c)) || resolve(name);
    const n = p && notes.get(p);
    let area = '';
    const index = notes.get('Core/Projects/Projects Index.md');
    if (index) area = parseProjectsIndex(index.text).get(name) || '';
    const areaPath = area ? resolve(area) : null;
    let last = null;
    for (const t of notes.values()) {
      if (!t.thread || t.thread.project !== name || t.thread.id === except) continue;
      if (!last || t.thread.last > last.thread.last) last = t;
    }
    return {
      project: name,
      note: n ? { path: n.path, layer: n.layer, fields: n.fields, leftOff: field(n.fields, 'Left off') || null, status: field(n.fields, 'Status') || null, text: n.text } : null,
      area: area ? { name: area, path: areaPath } : null,
      lastThread: last ? { id: last.thread.id, path: last.path, title: last.title, last: last.thread.last } : null,
    };
  }

  function list(prefix = '') {
    ready();
    const pre = String(prefix || '').replace(/^\/+|\/+$/g, '');
    return [...notes.values()]
      .filter((n) => !pre || n.path === pre || n.path.startsWith(`${pre}/`))
      .map((n) => ({ path: n.path, title: n.title, layer: n.layer, modified: n.modified }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  function stats() {
    ready();
    const layers = {};
    for (const n of notes.values()) layers[n.layer || '(root)'] = (layers[n.layer || '(root)'] || 0) + 1;
    return { notes: notes.size, layers, version, scannedAt };
  }

  refresh({ force: true });
  return { root, refresh, note, resolve, search, backlinks, context, list, stats, toPosix };
}
