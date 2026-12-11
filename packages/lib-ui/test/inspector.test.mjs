import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createInspector} from '../inspector-server.mjs';

test('background calls, HTTP and thrown failures share bounded, serialized local history', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'inspector-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const config = {directory,limit:8,catalog:{app:'app',nodes:[{id:'app'},{id:'peer'}],
    operations:['in','out'].map(id => ({id,from:id === 'in' ? 'peer':'app',to:id === 'in' ? 'app':'peer',method:'GET',
      responseFields:['displayName','apiKey','records'],requestFields:['params','password']}))}};
  const history = createInspector(config);
  const secret = 'private-token-should-never-survive';
  const jobs = Array.from({length:12}, () => history.outgoing('out',async () => ({status:403,body:secret}),{
    request:{params:{secret},password:secret},response:{apiKey:secret,displayName:secret,records:[secret]}}));
  await Promise.all(jobs);
  await assert.rejects(history.outgoing('out',async () => { throw Error(secret); }),new RegExp(secret));
  await history.record('in',200);
  await history.record(secret,200);
  const stored = createInspector(config);
  assert.equal((await stored.exchanges()).length,8);
  assert.deepEqual((await stored.exchanges('out')).map(r => r.status),[503,403,403,403,403,403,403]);
  assert.equal((await stored.exchanges('in'))[0].status,200);
  const example = (await stored.exchanges('out'))[1];
  assert.deepEqual(example.response,{displayName:'text',records:{items:1}});
  assert.deepEqual(example.request,{params:'object'});
  assert.ok(!(await fs.readFile(path.join(directory,'inspector-exchanges.json'),'utf8')).includes(secret));
});
