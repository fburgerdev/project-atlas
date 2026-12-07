// dataRepo emptied in config.json while the app runs turns its pushing off without a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataoff-'));
process.env.APP_AI_DATA = dir;
const { dataRepoTurnedOff } = await import('../server/datasync.js');
const file = path.join(dir, 'cfg.json');
const write = (obj) => fs.writeFileSync(file, JSON.stringify(obj));

test('an empty dataRepo in config.json turns saving off', () => {
  write({ dataRepo: '' });
  assert.equal(dataRepoTurnedOff(file, {}), true);
});

test('a set dataRepo, a missing key or an unreadable file keeps it on', () => {
  write({ dataRepo: 'https://github.com/x/y.git' });
  assert.equal(dataRepoTurnedOff(file, {}), false);
  write({ port: 1 });
  assert.equal(dataRepoTurnedOff(file, {}), false);
  fs.writeFileSync(file, '{ not json');
  assert.equal(dataRepoTurnedOff(file, {}), false);
});

test('APP_AI_DATA_REPO wins over the file', () => {
  write({ dataRepo: '' });
  assert.equal(dataRepoTurnedOff(file, { APP_AI_DATA_REPO: 'https://github.com/x/y.git' }), false);
  write({ dataRepo: 'https://github.com/x/y.git' });
  assert.equal(dataRepoTurnedOff(file, { APP_AI_DATA_REPO: '' }), true);
});
