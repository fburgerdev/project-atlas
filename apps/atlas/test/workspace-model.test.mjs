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

test('guides seed once, reload edits and stay scoped to the current data checkout',async t=>{
  const {defaultGuide,readGuide,guidedApps}=await import('../../agent-guide.mjs');
  const {planWorkspace}=await import('../layout-data.mjs');
  const root=fixture(t);
  const names=new Set(guidedApps.map(id=>'apps/'+id+'/seed'));
  const plan=()=>planWorkspace({names,text:async()=>null});
  const first=await plan();
  for (const app of guidedApps) {
    const rel='apps/'+app+'/Agent/AGENT.md';
    assert.equal(first.get(rel).content.trim(),defaultGuide(app));
    names.add(rel);
  }
  assert.equal((await plan()).has('apps/hestia/Agent/AGENT.md'),false);
  const app=path.join(root,'apps','hestia');
  const folder=path.join(app,'Agent');
  fs.mkdirSync(folder,{recursive:true});
  const file=path.join(folder,'AGENT.md');
  const read=()=>readGuide('hestia',null,path.join(root,'apps'));
  assert.equal(read().source,'default');
  fs.writeFileSync(path.join(app,'AGENT.md'),'Legacy guide');
  assert.equal(read().text,'Legacy guide');
  fs.writeFileSync(file,'First guide');
  const firstEdit=read();
  assert.equal(firstEdit.source,'workspace');
  fs.writeFileSync(file,'Second guide');
  assert.notEqual(read().revision,firstEdit.revision);
  assert.equal(read().text,'Second guide');
  assert.equal(readGuide('hestia',app,root).source,'default');
  assert.throws(()=>readGuide('../hestia',app),/Unknown/);
  for (const invalid of [' ',Buffer.from([255]),'a'.repeat(65537)]) {
    fs.writeFileSync(file,invalid);
    assert.throws(read,/AGENT.md/);
  }
  fs.unlinkSync(file);
  const outside=path.join(root,'outside');
  fs.writeFileSync(outside,'Must stay private');
  fs.linkSync(outside,file);
  assert.throws(read,/AGENT.md/);
  if(process.platform!=='win32') {
    fs.unlinkSync(file);
    fs.symlinkSync(outside,file);
    assert.throws(read,/AGENT.md/);
    fs.renameSync(folder,folder+'-old');
    fs.symlinkSync(folder+'-old',folder,'dir');
    assert.throws(read,/AGENT.md/);
  }
});
