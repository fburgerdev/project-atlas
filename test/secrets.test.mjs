import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('credentials go through age and come back (where age is installed)', async (t) => {
  try { execFileSync('age', ['--version']); execFileSync('age-keygen', ['--version']); } catch { return t.skip('no age'); }
  const dir = mkdtempSync(path.join(tmpdir(), 'atlas-age-'));
  const key = path.join(dir, 'key.txt');
  execFileSync('age-keygen', ['-o', key], { stdio: 'ignore' });
  process.env.ATLAS_AGE_IDENTITY = key;
  const { createSecrets } = await import('../secrets.mjs?' + Date.now());
  const s = createSecrets();
  const st = await s.init();
  assert.equal(st.available, true, st.reason);
  const text = await s.encrypt({ type: 'key', key: 'sk-test-123456' });
  assert.match(text, /BEGIN AGE ENCRYPTED FILE/);
  assert.doesNotMatch(text, /sk-test/);
  assert.deepEqual(await s.decrypt(text), { type: 'key', key: 'sk-test-123456' });
  const file = path.join(dir, 'Secrets.md');
  writeFileSync(file, 'iban: X\n- api_test: value-1\n');
  execFileSync('age', ['-r', st.recipient, '-o', file + '.age', file]);
  assert.equal(await s.lineFrom(file + '.age', 'api_test'), 'value-1');
});
