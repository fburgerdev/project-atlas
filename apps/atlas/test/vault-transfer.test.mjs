import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { createDataHome } from '../datahome.mjs';
import { createTransferCoordinator } from '../transfer-coordinator.mjs';
import { exportVault, acceptVault } from '../vault-transfer.mjs';

const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim();
const commit = (dir,message) => {
  git(dir,'-c','user.name=Hestia','-c','user.email=hestia@example.test','commit','-qm',message);
  return git(dir,'rev-parse','HEAD');
};
async function fixture(t) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'hestia-vault-'));
  t.after(() => fs.rm(profile,{recursive:true,force:true}));
  const repo = path.join(profile,'data.git'), dir = path.join(profile,'mnemo');
  git(profile,'init','--bare','-b','main',repo);
  git(profile,'clone',repo,dir);
  const write = async (name,text) => {
    await fs.mkdir(path.dirname(path.join(dir,name)),{recursive:true});
    await fs.writeFile(path.join(dir,name),text);
    git(dir,'-c','core.autocrlf=false','add','--',name);
  };
  await write('apps/other/data.md','unchanged');
  await write('apps/mnemo/Threads/Old.md','old');
  commit(dir,'seed');
  git(dir,'push','origin','main');
  const home = createDataHome({repo,dir:path.join(profile,'director'),stateFile:path.join(profile,'state.json')});
  assert.equal(await home.init(),true);
  return {profile,repo,dir,home,write,send:()=>exportVault(profile,{from:dir,ref:'main'})};
}

test('replays a lost receipt without another merge, preserving Hestia ancestry and independent Director edits',async t=>{
  const {dir,repo,home,write,send} = await fixture(t);
  await fs.writeFile(path.join(home.dir,'apps/other/data.md'),'laptop');
  git(dir,'rm','apps/mnemo/Threads/Old.md');
  await write('apps/mnemo/Threads/2026-12-13 Prüfung 🌱.md','Thread: demo\n');
  await write('apps/mnemo/Core/Notes.md','first');
  const first = commit(dir,'Hestia: export threads');
  await write('apps/mnemo/Core/Notes.md','second');
  await write('apps/mnemo/Artifacts/Opportunities/Log.md','done');
  await write('apps/mnemo/Work/Project/Brief.txt','fixture');
  const second = commit(dir,'Hestia: file outcomes');
  const packet = await send();
  assert.equal(packet.commits.length,2);
  assert.ok(!JSON.stringify(packet).includes('apps/other'));
  const published = await acceptVault(home,packet);
  assert.equal(git(repo,'rev-parse','main'),published);
  for (const id of [first,second]) git(repo,'merge-base','--is-ancestor',id,'main');
  assert.equal(git(repo,'show','main:apps/other/data.md'),'laptop');
  assert.equal(git(repo,'show','main:apps/mnemo/Core/Notes.md'),'second');
  assert.equal(await acceptVault(home,packet),null);
  assert.equal(git(repo,'rev-parse','main'),published);
});

test('rejects substituted bases, changed commit identities, secret material and out-of-scope paths before touching main',async t=>{
  const {profile,dir,repo,home,write,send} = await fixture(t);
  await write('apps/mnemo/Core/Notes.md','safe');
  commit(dir,'ordinary note');
  const packet = await send();
  const secret = 'ghp_' + 'z'.repeat(35);
  for (const change of [
    p => {p.base = '1'.repeat(40);},
    p => {p.base = 'HEAD';},
    p => {p.commits[0].raw = p.commits[0].raw.replace('parent '+p.base,'parent '+'9'.repeat(40));},
    p => {p.commits[0].raw += 'substituted';},
    p => {p.commits[0].files[0].text = 'changed';},
    p => {p.commits[0].files[0].text = secret;},
    ...['other/data.md','mnemo/Core/../Secrets.md','mnemo/Core/.git/config.md','mnemo/Core/Secrets.md',
      'mnemo/Threads/example.exe','mnemo/Core/Projects/plan.md','mnemo/Artifacts/other.md'].map(name =>
      p => {p.commits[0].files[0].file = 'apps/'+name;}),
  ]) {
    const bad = structuredClone(packet);
    change(bad);
    await assert.rejects(acceptVault(home,bad),/Hestia vault/);
    assert.equal(git(home.dir,'rev-parse','HEAD'),packet.base);
    assert.equal(git(repo,'rev-parse','main'),packet.base);
  }
  await assert.rejects(exportVault(profile,{from:home.dir,ref:'main'}),/own mnemo/);
  await assert.rejects(exportVault(profile,{from:dir,ref:'other'}),/main/);
  await write('apps/mnemo/Core/Notes.md',secret);
  commit(dir,'hidden by later edit');
  await write('apps/mnemo/Core/Notes.md','safe again');
  commit(dir,'clean tip');
  await assert.rejects(send(),/data guard/);
});

test('never exports an executable or link even when it has a Markdown name',async t=>{
  const {dir,send} = await fixture(t);
  const blob = git(dir,'rev-parse','HEAD:apps/mnemo/Threads/Old.md');
  git(dir,'update-index','--add','--cacheinfo','120000,'+blob+',apps/mnemo/Threads/Link.md');
  commit(dir,'link');
  await assert.rejects(send(),/links/);
});

test('only the current remote owner can publish, and a return cannot race an in-flight publication',async t=>{
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'vault-authority-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file = path.join(root,'journal.json');
  const row = {app:'hestia',id:randomUUID(),phase:'away',from:'laptop',to:'hub'};
  const reject = () => assert.fail('unexpected publication');
  await assert.rejects(createTransferCoordinator({file}).withRemoteOwner('hestia','hub',row.id,reject),/handover/);
  await fs.writeFile(file,JSON.stringify({apps:{hestia:row},receipts:{}}));
  const owner = createTransferCoordinator({file});
  await assert.rejects(owner.withRemoteOwner('hestia','other',row.id,reject),/handover/);
  await assert.rejects(owner.withRemoteOwner('hestia','hub',randomUUID(),reject),/handover/);
  await owner.withRemoteOwner('hestia','hub',row.id,async () => {
    await assert.rejects(owner.move('hestia','hub'),/busy/);
  });
});

test('large working copies can change line endings only, with full guard checks on both devices', async t => {
  const {dir,repo,home,write,send} = await fixture(t);
  const name = 'apps/mnemo/Work/Demo/Preview.html';
  const content = 'x'.repeat(2_000_001);
  await write(name,content+'\n');
  commit(dir,'base working copy');
  git(dir,'push','origin','main');
  git(home.dir,'pull','--ff-only','origin','main');
  await write(name,content+'\r\n');
  const id = commit(dir,'Windows copy');
  const packet = await send();
  const file = packet.commits[0].files[0];
  file.text += 'changed';
  await assert.rejects(acceptVault(home,packet),/line-ending/);
  file.text += ' ghp_'+'a'.repeat(35);
  await assert.rejects(acceptVault(home,packet),/data guard/);
  await acceptVault(home,await send());
  git(repo,'merge-base','--is-ancestor',id,'main');
  await write(name,content+'changed');
  commit(dir,'modified document');
  await assert.rejects(send(),/line-ending/);
});
