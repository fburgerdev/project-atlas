import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {watchEchoSources} from '../echo-watch.mjs';

test('a publisher created after Atlas boots still wakes Echo', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-watch-'));
  await fs.mkdir(path.join(root,'apps'));
  let signals = 0;
  const close = watchEchoSources(root,()=>signals++,()=>{});
  t.after(async()=>{close(); await fs.rm(root,{recursive:true,force:true});});
  const dir = path.join(root,'apps','hermes');
  await fs.mkdir(dir);
  for (let n=0;!signals && n<50;n++) await delay(30);
  assert.ok(signals);
  await delay(150);
  const previous = signals;
  await fs.writeFile(path.join(dir,'contacts.json'),'[]');
  for (let n=0;signals===previous && n<50;n++) await delay(30);
  assert.ok(signals > previous);
});
