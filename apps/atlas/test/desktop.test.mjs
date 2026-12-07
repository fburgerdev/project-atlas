import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { missingDevDeps, expandEnv } from '../desktop.mjs';

test('missingDevDeps names the dev dependencies not installed', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'atlas-desktop-'));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: { electron: '1', '@electron/packager': '1' } }));
  assert.deepEqual(missingDevDeps(dir), ['electron', '@electron/packager']);
  mkdirSync(path.join(dir, 'node_modules', '@electron', 'packager'), { recursive: true });
  writeFileSync(path.join(dir, 'node_modules', '@electron', 'packager', 'package.json'), '{}');
  assert.deepEqual(missingDevDeps(dir), ['electron']);
  assert.deepEqual(missingDevDeps(path.join(dir, 'nope')), []);
});

test('expandEnv fills in Windows and POSIX variables', () => {
  const env = { LOCALAPPDATA: 'C:\\L', HOME: '/h' };
  assert.equal(expandEnv('%LOCALAPPDATA%\\Programs\\x.exe', env), 'C:\\L\\Programs\\x.exe');
  assert.equal(expandEnv('$HOME/a/${HOME}', env), '/h/a//h');
  assert.equal(expandEnv('%NOPE%\\x', env), '%NOPE%\\x');
});
