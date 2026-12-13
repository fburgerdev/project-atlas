import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { publishEcho } from '../echo-publish.mjs';

test('a busy cleanup cannot hide a render failure or undo publication', async t => {
  const remote = await fs.mkdtemp(path.join(os.tmpdir(),'echo-cleanup-'));
  const remove = fs.rm;
  t.after(() => remove(remote,{recursive:true,force:true,maxRetries:5}));
  execFileSync('git',['init','-q','--bare','-b','main',remote]);
  const warn = t.mock.method(console,'warn',()=>{});
  t.mock.method(fs,'rm',async (dir,options)=>{
    await remove(dir,options);
    assert.ok(options.maxRetries > 0);
    throw Object.assign(Error('busy'),{code:'EBUSY'});
  });
  await assert.rejects(publishEcho(()=>{throw Error('render failed');},{remote}),/render failed/);
  const {sha} = await publishEcho(dir=>fs.writeFile(path.join(dir,'note.md'),'ok'),{remote});
  assert.equal(execFileSync('git',['-C',remote,'rev-parse','main'],{encoding:'utf8'}).trim(),sha);
  assert.deepEqual(warn.mock.calls.map(c=>c.arguments[1]),['EBUSY','EBUSY']);
});
