import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { defineServer, defineTool, fail, ok } from '../mcptools.js';

const location = { root: z.enum(['vault', 'transcripts']), path: z.string() };
const chunkSize = 8192;

async function permitted(policy, file) {
  const verdict = await policy('Read', { file_path: file });
  if (verdict.behavior !== 'allow') throw new Error('Access denied by read policy.');
}

async function resolveChild(base, dir, name, policy) {
  const file = await fs.realpath(path.join(dir, name));
  const rel = path.relative(base, file);
  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) {
    throw new Error('Access denied outside the selected root.');
  }
  await permitted(policy, file);
  return file;
}

// Check each component so even a missing child of an escaping junction is denied.
async function resolveTarget(root, relative, policy) {
  const parts = relative.split(/[\\/]/);
  if (/^[\\/]|[:\0]/.test(relative) || parts.includes('..')) {
    throw new Error('Access denied. Use a relative path without .. or a drive prefix.');
  }
  const base = await fs.realpath(root);
  await permitted(policy, base);
  let file = base;
  for (const part of parts) {
    if (!part || part === '.') continue;
    file = await resolveChild(base, file, part, policy);
  }
  return { base, file };
}

async function readChunk(file, offset) {
  if (!(await fs.stat(file)).isFile()) throw new Error('Expected a regular file.');
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (offset > size) throw new Error('Offset is past the end of the file.');
    const bytes = Buffer.alloc(chunkSize);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
    const more = offset + bytesRead < size;
    // Streaming leaves an incomplete code point for the next byte offset.
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const text = decoder.decode(bytes.subarray(0, bytesRead), { stream: more });
    if (more && !text) throw new Error('Short read. Retry this offset.');
    return { text, nextOffset: more ? offset + Buffer.byteLength(text) : null };
  } finally {
    await handle.close();
  }
}

export function extractFiles({ cwd, readDirs, policy }) {
  function tool(name, description, shape, run) {
    const schema = z.object(shape);
    return defineTool(name, description, shape, async args => {
      const label = String(args.root) + '/' + String(args.path);
      const parsed = schema.safeParse(args);
      if (!parsed.success) return fail(label + ': Expected root vault or transcripts, a relative path and an optional nonnegative byte offset.');
      const input = parsed.data;
      const root = input.root === 'vault' ? cwd : readDirs?.[0];
      if (!root) return fail(label + ': No directory supplied for this extraction.');
      try {
        const { base, file } = await resolveTarget(root, input.path, policy);
        return ok(JSON.stringify(await run(file, input, base)));
      } catch (err) {
        // Native errors include absolute paths, sometimes even the target of a link.
        const reason = { ENOENT: 'File or directory not found', EACCES: 'Access denied', EPERM: 'Access denied',
          ENOTDIR: 'Expected a directory', ERR_ENCODING_INVALID_ENCODED_DATA: 'Invalid UTF-8 or offset inside a character' }[err.code];
        return fail(label + ': ' + (reason || err.code || err.message));
      }
    });
  }

  return defineServer({ name: 'extract', tools: [
    tool('list_directory', 'List readable entries. Use "." for the root.', location, async (dir, input, base) => {
      const entries = [];
      for (const name of await fs.readdir(dir)) {
        try {
          const file = await resolveChild(base, dir, name, policy);
          const stat = await fs.stat(file);
          if (stat.isFile() || stat.isDirectory()) entries.push({ name, type: stat.isFile() ? 'file' : 'directory' });
        } catch { /* Omit inaccessible entries and escaping links. */ }
      }
      return { entries };
    }),
    tool('read_file', 'Read UTF-8 text. Pass nextOffset as offset until nextOffset is null.',
      { ...location, offset: z.number().int().nonnegative().optional() },
      (file, { offset = 0 }) => readChunk(file, offset)),
  ] });
}
