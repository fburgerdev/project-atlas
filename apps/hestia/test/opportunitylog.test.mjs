import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendOutcomes, opportunityLog } from '../server/opportunitylog.js';

const card = { key:'opp:test', type:'opportunity', channel:'mail', ts:12345,
  title:'One | two', reason:'First\nsecond', outcome:'declined' };

test('appending decisions preserves existing log entries and ignores replayed IDs', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'card-log-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const log = path.join(root,opportunityLog);
  assert.equal(appendOutcomes(root,[card,card]),1);
  const once = fs.readFileSync(log,'utf8');
  assert.match(once,/One &#124; two .* rejected \| First second/);
  assert.equal(appendOutcomes(root,[card]),0);
  assert.equal(fs.readFileSync(log,'utf8'),once);
  fs.writeFileSync(log,'unrecognized document');
  assert.throws(() => appendOutcomes(root,[card]),/Unexpected table/);
  assert.equal(fs.readFileSync(log,'utf8'),'unrecognized document');
});

test('appending card decisions refuses linked folders', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'card-link-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const outside = path.join(root,'unrelated');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside,path.join(root,'Artifacts'),'junction');
  assert.throws(() => appendOutcomes(root,[card]),/vault directory/);
  assert.deepEqual(fs.readdirSync(outside),[]);
});
