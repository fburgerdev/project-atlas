import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { workspaceModel } from '../workspace-model.mjs';
import { selectedProvider } from '../../model-provider.mjs';
import { ownerProjection } from '../../mnemo/lib/echo-sources.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'atlas-ai-test-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  return root;
}

test('standby changes the active selection, retains it offline and rejects unknown providers', async t => {
  const root = fixture(t);
  const previous = process.env.ATLAS_MODEL_FILE;
  t.after(() => {
    if (previous === undefined) delete process.env.ATLAS_MODEL_FILE;
    else process.env.ATLAS_MODEL_FILE = previous;
  });
  const primary = workspaceModel({ data:path.join(root,'a'), authority:path.join(root,'home','selection'),
    director:{ status:()=>({active:true}),run:async fn=>fn() } });
  let online = true;
  const peer = workspaceModel({ data:path.join(root,'b'), director:{status:()=>({active:false, device:'b'})},owner:()=> 'a',
    request:async (owner,op,msg) => {
      assert.equal(owner,'a');
      assert.equal(op,'workspace-model');
      if (!online) throw Error('offline');
      return primary.receive(msg);
    } });
  process.env.ATLAS_MODEL_FILE = peer.file;
  assert.equal(selectedProvider(),'');
  await peer.sync({provider:'codex'});
  assert.equal(selectedProvider(),'codex');
  assert.equal((await primary.sync()).provider,'codex');
  online = false;
  await assert.rejects(peer.sync({provider:'claude'}), /offline/);
  assert.equal(selectedProvider(),'codex');
  online = true;
  await assert.rejects(peer.sync({provider:'unknown'}));
  await primary.sync({provider:'claude'});
  await peer.sync();
  assert.equal(selectedProvider(),'claude');
  await peer.sync({provider:''});
  assert.equal(selectedProvider(),'');
});

test('paired Echo reads the current calendar and ignores a stale seed', async t => {
  const root = fixture(t);
  for (const dir of ['apps','paired-apps']) {
    fs.mkdirSync(path.join(root,dir,'chronos'),{recursive:true});
    fs.writeFileSync(path.join(root,dir,'chronos','entries.json'), JSON.stringify({entries:[{id:'one',title:dir}]}));
  }
  assert.equal((await ownerProjection(root,'chronos',{paired:true})).ownerRecords[0].title,'paired-apps');
  assert.equal((await ownerProjection(root,'chronos')).ownerRecords[0].title,'apps');
});
