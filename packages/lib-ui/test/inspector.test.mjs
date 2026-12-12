import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createInspector} from '../inspector-server.mjs';

test('failed journal replacement retains queued records for the next save', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'inspector-save-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const errors = [];
  const config = {directory,onError:msg => errors.push(msg),catalog:{app:'app',nodes:[{id:'app'},{id:'peer'}],
    operations:[{id:'sample',from:'app',to:'peer',method:'GET'}]}};
  const journal = createInspector(config);
  const file = path.join(directory,'inspector-exchanges.json');
  await journal.record('sample',200);
  await fs.rename(file,file+'.saved');
  await fs.mkdir(file);
  await journal.record('sample',201);
  assert.deepEqual(errors,['Inspector history write failed']);
  assert.deepEqual((await fs.readdir(directory)).sort(),['inspector-exchanges.json','inspector-exchanges.json.saved']);
  await fs.rmdir(file);
  await fs.rename(file+'.saved',file);
  await journal.record('sample',202);
  assert.deepEqual((await createInspector(config).exchanges()).map(row=>row.status),[202,201,200]);
});

test('safe values, binary and truncation markers survive restart under current policy', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'inspector-preview-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const op = {id:'sample',from:'app',to:'peer',method:'POST',requestFields:['phase','count','ok','note','attachment','apiKey'],
    requestPolicy:{phase:{enum:['ready','busy']},count:'number',ok:'boolean',apiKey:{enum:['private']}}};
  const config = {directory,catalog:{app:'app',nodes:[{id:'app'},{id:'peer'}],operations:[op]}};
  const journal = createInspector(config);
  op.responseFields = Array.from({length:13},(_,i) => 'field' + i);
  await journal.record('sample',200,Date.now(),{response:Object.fromEntries(op.responseFields.map(k => [k,42]))});
  const request = {phase:'ready',count:0,ok:false,note:'private'.repeat(1000),attachment:new Uint8Array([9]),apiKey:'private'};
  await journal.record('sample',200,Date.now(),{request,response:Buffer.from('private'),responseTruncated:true});
  await journal.record('sample',200,Date.now(),{request:{phase:'private',count:Infinity,ok:'true'},responseBinary:true});
  const expected = {phase:{value:'ready'},count:{value:0},ok:{value:false},note:'text',attachment:'binary',$truncated:true};
  for (const reader of [journal,createInspector(config)]) {
    const [invalid,valid,clipped] = await reader.exchanges('sample');
    assert.equal(clipped.response.$truncated,true);
    assert.equal(clipped.response.field11,'number');
    assert.ok(!Object.hasOwn(clipped.response,'field12'));
    assert.deepEqual(valid.request,expected);
    assert.deepEqual(valid.response,{$body:'binary',$truncated:true});
    assert.deepEqual(invalid.request,{phase:'text',count:'number',ok:'text'});
    assert.deepEqual(invalid.response,{$body:'binary'});
  }
  const file = path.join(directory,'inspector-exchanges.json');
  const disk = await fs.readFile(file,'utf8');
  assert.doesNotMatch(disk,/private|apiKey/);
  const saved = JSON.parse(disk);
  saved[1].request.note = {value:'private'};
  saved[1].request.ok = {value:'false'};
  saved[1].response.$body = 'private';
  saved[1].response.$truncated = 'private';
  await fs.writeFile(file,JSON.stringify(saved));
  op.requestPolicy.phase.enum = ['busy'];
  const restored = (await createInspector(config).exchanges())[1];
  assert.deepEqual(restored.request,{count:{value:0},attachment:'binary',$truncated:true});
  assert.deepEqual(restored.response,{});
});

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
