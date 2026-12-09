import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('upgrades the old preload default and preserves custom lists', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hestia-preload-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.APP_AI_DATA = dir;
  const { CONFIG_FILE, loadConfig } = await import('../server/config.js');
  const defaults = loadConfig().preload;
  assert.ok(defaults.includes('Agent/Reply Format.md'));
  for (const folder of ['Claude', 'Agent']) {
    const preload = [`${folder}/Instructions.md`, `${folder}/Thinking With Me.md`];
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ preload }));
    assert.deepEqual(loadConfig().preload, defaults);
  }
  for (const preload of [[], ['Agent/My rules.md'], defaults]) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ preload }));
    assert.deepEqual(loadConfig().preload, preload);
  }
});
