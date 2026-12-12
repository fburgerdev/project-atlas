import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPolicy } from '../server/policy.js';
import { extractFiles } from '../server/providers/extractfiles.js';
import { cleanup } from './helpers.mjs';

test('bounded UTF-8 reads and filtered listings stay within the selected batch', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'Hestia input test '));
  t.after(() => cleanup(tmp));
  const cwd = path.join(tmp, 'Vault');
  const batch = path.join(tmp, 'Saved batches', 'selected');
  const sibling = path.join(tmp, 'Saved batches', 'other');
  for (const dir of [cwd, batch, sibling]) fs.mkdirSync(dir, { recursive: true });
  const hidden = path.join(batch, 'private');
  fs.mkdirSync(hidden);
  for (const dir of [hidden, sibling]) fs.writeFileSync(path.join(dir, 'secret.md'), 'PROTECTED');
  fs.symlinkSync(sibling, path.join(batch, 'escape'), 'junction');
  fs.symlinkSync(hidden, path.join(batch, 'alias'), 'junction');
  const original = '\uFEFF' + 'x'.repeat(8188) + '😀\r\nGrüße 世界'.repeat(2000);
  fs.writeFileSync(path.join(batch, 'Long input.md'), original);
  const opts = { mode: 'extract', cwd, readDirs: [batch, sibling] };
  const check = buildPolicy(opts);
  for (const name of ['list_directory', 'read_file']) {
    const tool = 'mcp__extract__' + name;
    assert.equal((await check(tool, {})).behavior, 'allow');
    assert.equal((await buildPolicy({ ...opts, mode: 'thread' })(tool, {})).behavior, 'deny');
  }
  assert.equal((await check('mcp__extract__write_file', {})).behavior, 'deny');
  const policy = (name, args) => args.file_path === hidden ? { behavior: 'deny' } : check(name, args);
  const { tools } = extractFiles({ ...opts, policy });
  const call = (name, file, offset) => tools.find(tool => tool.name === name).handler({ root: 'transcripts', path: file, offset });
  const read = async offset => JSON.parse((await call('read_file', 'Long input.md', offset)).content[0].text);
  let offset = 0, text = '', chunks = 0;
  do {
    const part = await read(offset);
    assert.deepEqual(await read(offset), part);
    assert.ok(Buffer.byteLength(part.text) <= 8192);
    text += part.text;
    chunks++;
    offset = part.nextOffset;
    if (offset !== null) assert.equal(offset, Buffer.byteLength(text));
  } while (offset !== null);
  assert.ok(chunks > 2);
  assert.equal(text, original);
  assert.match((await call('read_file', 'Missing.md')).content[0].text, /transcripts\/Missing.md: .*not found/);
  assert.deepEqual(JSON.parse((await call('list_directory', '.')).content[0].text).entries, [{ name: 'Long input.md', type: 'file' }]);
  for (const dir of ['private', 'alias', 'escape', '../other', '..\\other', sibling, '/outside', 'C:\\other', '\\\\host\\share']) {
    for (const [tool, file] of [['list_directory', dir], ['read_file', dir + '/secret.md']]) {
      const out = await call(tool, file);
      assert.equal(out.isError, true, file);
      assert.match(out.content[0].text, /Access denied/);
      assert.ok(!JSON.stringify(out).includes('PROTECTED'));
    }
  }
});
