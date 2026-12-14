import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { renderEcho } from '../lib/echo-render.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mnemo-echo-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const vaultRoot = path.join(root,'vault'), outputDir = path.join(root,'stage');
  await Promise.all([vaultRoot,outputDir].map(dir => fs.mkdir(dir)));
  return {
    vaultRoot, outputDir,
    async write(rel, data) {
      const file = path.join(vaultRoot,rel);
      await fs.mkdir(path.dirname(file),{ recursive: true });
      await fs.writeFile(file,data);
    },
    read: rel => fs.readFile(path.join(outputDir,rel),'utf8'),
    render: projection => renderEcho({ vaultRoot,outputDir,projection }),
  };
}

test('renders GTD, archived Oater and an empty container from publisher structure', async t => {
  const f = await fixture(t);
  const node = (id, parentId, terminal = false, archived = false) => ({ id,parentId,title:id,terminal,archived,content:id });
  const nodes = [node('Send','Project',true),node('Empty',null),node('Card','Queue',true),
    node('Project','Area'),node('Area',null),node('Oater',null,true),node('Board',null,false,true),node('Queue','Board')];
  await f.write('Work/Project/Brief.md','[note](../../Core/Topic.md)');
  await f.write('Core/Topic.md','[brief](../Work/Project/Brief.md)');
  await f.write('Core/Calendar.md','old calendar');
  await f.render({ nodes, files: [
    { path:'Core/Calendar.md', content:'current calendar' },
    { path:'Work/Project/Brief.md', content:'current [note](../../Core/Topic.md)' },
  ] });
  assert.equal(await f.read('Core/Calendar.md'),'current calendar');
  assert.equal(await f.read('Work/Area/Project/Brief.md'),'current [note](../../../Core/Topic.md)');
  assert.equal(await f.read('Core/Topic.md'),'[brief](../Work/Area/Project/Brief.md)');
  assert.equal(await f.read('Work/Area/Project/Send.md'),'Send');
  assert.equal(await f.read('Work/Oater.md'),'Oater');
  assert.equal(await f.read('Archive/Work/Board/Queue/Card.md'),'Card');
  assert.equal(await f.read('Work/Empty/.keep'),'');
});

test('legacy notes link to histories, actual thread names and arbitrary channels',async t => {
  const f = await fixture(t);
  await f.write('Brain/People/Ada.md','# Ada\nLast contacted: 01-02-2020\n[[Threads/t|Call]] and [[Topic]].');
  await f.write('Threads/Wednesday call.md','Thread: t\n\nFlorian said hello.');
  await f.write('Brain/Topic.md','# Topic\n[other](../Brain/People/Ada.md)');
  await f.write('Claude/Guidance.md','Navigate via [[Brain/People/Ada]].');
  await f.write('Files/Protected.pdf.age','age-encryption.org/v1\nsynthetic');
  await f.write('Work/A/Report.pdf','synthetic PDF fixture');
  await f.write('Core/Secrets.md','excluded');
  await f.write('Files/credentials.json','excluded');
  const historyPath = 'Contacts/Ada/History.md';
  const otherHistory = 'Contacts/Bea/History.md';
  await f.render({
    files: [{ path: historyPath,content:'[source](../../Messages/Signal/s1.md)' },{ path:otherHistory,content:'History' }],
    people: [{ notePath:'Core/People/Ada.md',historyPath,lastContact:'02-03-2021' },{ historyPath:otherHistory }],
    messages: [{ channel:'Signal',id:'s1',title:'Message',content:'Source message' }],
  });
  const ada = await f.read('Core/People/Ada.md');
  assert.match(ada,/Last contacted: 02-03-2021/);
  assert.match(ada,/\.\.\/\.\.\/Threads\/Wednesday%20call\.md/);
  assert.match(ada,/\.\.\/Topic\.md/);
  assert.match(ada,/\.\.\/\.\.\/Contacts\/Ada\/History\.md/);
  assert.match(await f.read('Contacts/Index.md'),/\[Bea\]\(Bea\/History\.md\)/);
  assert.match(await f.read('Agent/Guidance.md'),/\.\.\/Core\/People\/Ada\.md/);
  assert.match(await f.read('Core/Topic.md'),/\(People\/Ada\.md\)/);
  assert.equal(await f.read('Messages/Signal/s1.md'),'# Message\n\nSource message');
  assert.equal(await f.read('Work/A/Report.pdf'),'synthetic PDF fixture');
  assert.equal(await f.read('Files/Protected.pdf.age'),'age-encryption.org/v1\nsynthetic');
  for (const rel of ['Files/credentials.json','Core/Secrets.md']) await assert.rejects(f.read(rel),{ code:'ENOENT' });
});

test('rejects invalid projections before writing to staging', async t => {
  const f = await fixture(t);
  for (const projection of [
    { files:[{path:'Core/../Leak.md',content:''}] },
    { files:[{path:'Core/A.md',content:''},{path:'Core/a.md',content:''}] },
    { messages:[{channel:'../Bad',id:'x',content:''}] },
    { nodes:[{id:'a',title:'a',terminal:false,parentId:'a'}] },
    { nodes:[{id:'a',title:'a',terminal:true,parentId:'missing'}] },
    { people:[{historyPath:'Contacts/Absent/History.md'}] },
    { files:[{path:'Core/Note.md',content:'prefix '.repeat(350000) + 'ghp_' + 'x'.repeat(40)}] },
  ]) {
    await assert.rejects(f.render(projection));
    assert.deepEqual(await fs.readdir(f.outputDir),[]);
  }
});

test('rejects an exported symlink and plaintext shadows of protected files',async t => {
  const f = await fixture(t);
  await f.write('Files/X.age','age-encryption.org/v1\nsynthetic');
  await f.write('Files/X','plain');
  await assert.rejects(f.render(),/counterpart/);
  await fs.rm(path.join(f.vaultRoot,'Files/X'));
  // A junction is available on Windows without the privilege required by a file symlink.
  await fs.symlink(f.outputDir,path.join(f.vaultRoot,'Files/link'),process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.render(),/Symlink/);
  assert.deepEqual(await fs.readdir(f.outputDir),[]);
});

test('thematic projection links exact GTD notes both ways and preserves links from existing notes',async t=>{
  const f=await fixture(t);
  await f.write('Core/Work/Pilot.md','Read [sources](../Source.md) or [manual](./absent.md).');
  await f.write('Core/Source.md','[Pilot](Work/Pilot.md)');
  const nodes=[{id:'gtd:a',title:'Office',terminal:false,knowledge:{note:'Core/Area.md',kind:'area',rank:0}},
    {id:'gtd:p',title:'Trial',parentId:'gtd:a',terminal:false,content:'# Trial',knowledge:{note:'Core/Work/Pilot.md',kind:'project'}}];
  await f.render({nodes,thematic:true,guides:{}});
  const project=await f.read('Knowledge/Trees/GTD/0. Office/Trial.md');
  assert.match(project,/\.\.\/\.\.\/\.\.\/Source.md/);
  assert.match(project,/Productivity\/Office\/Trial\/Overview.md/);
  assert.match(project,/manual \(source unavailable in Echo\)/);
  assert.match(await f.read('Knowledge/Source.md'),/Trees\/GTD\/0\.%20Office\/Trial.md/);
  assert.match(await f.read('Productivity/Office/Trial/Overview.md'),/Knowledge\/Trees\/GTD\/0\.%20Office\/Trial.md/);
});

test('Athena outcome enriches advice without placing it in the human input index',async t=>{
  const f=await fixture(t);
  await f.write('Core/Topic.md','# Topic');
  const record={threadId:'t',id:'hestia:t:advice-0',source:'hestia',kind:'turn',author:'system',automated:true,
    ts:50,text:'Keep waiting.',decision:{revision:0,question:'Wait?',status:'answered',answer:'keep'}};
  await f.render({records:[record],ownerRecords:[{source:'athena',author:'system',kind:'review-result',id:'hestia:t:answer',outcome:'keep'}]});
  const [name]=await fs.readdir(path.join(f.outputDir,'Echo/records'));
  assert.equal(JSON.parse(await f.read('Echo/records/'+name)).decision.result,'keep');
  assert.deepEqual(JSON.parse(await f.read('Echo/athena.json')),[]);
  assert.deepEqual(JSON.parse(await f.read('Echo/mnemo.json')),[]);
});
