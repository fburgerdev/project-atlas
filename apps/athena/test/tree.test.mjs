import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { waitingServer } from '../lib/http.mjs';
import { treeStore } from '../lib/tree.mjs';

async function fixture(t, workflow) {
  const dir = mkdtempSync(path.join(tmpdir(), 'athena-tree-'));
  const trees = treeStore(dir);
  const server = waitingServer({}, trees);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/trees/' + workflow;
  const read = async () => (await fetch(url)).json();
  let revision = 0;
  async function send(command, status = 200) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision, ...command }) });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    if (res.ok) revision = data.revision;
    return data.id;
  }
  return { send, read, reopen: () => treeStore(dir).read(workflow),
    add: (type, title, parent) => send({ op: 'add', type, title, parent }) };
}

test('GTD project keeps its identity and children when moved; root actions are ordered', async t => {
  const { add, send, read, reopen } = await fixture(t, 'gtd');
  const a = await add('area', 'First area');
  const b = await add('area', 'Second area');
  const project = await add('project', 'Pilot', a);
  const child = await add('next-action', 'Call supplier', project);
  const root = await add('next-action', 'Book room');
  await send({ op: 'move', id: project, parent: b });
  await send({ op: 'move', id: root, index: 0 });
  await send({ op: 'rename', id: b, title: 'Operations' });
  await send({ op: 'transition', id: project, state: 'paused' }, 400);
  await send({ op: 'transition', id: project, state: 'paused', condition: 'Supplier confirms' });
  await send({ op: 'remove', id: b }, 400);
  await send({ op: 'remove', id: a, revision: 0 }, 409);
  await send({ op: 'remove', id: a });
  const snapshot = await read();
  assert.deepEqual(reopen(), snapshot);
  const node = id => snapshot.nodes.find(n => n.id === id);
  assert.equal(node(b).title, 'Operations');
  assert.equal(node(project).parent, b);
  assert.equal(node(project).condition, 'Supplier confirms');
  assert.equal(node(child).parent, project);
  assert.equal(snapshot.nodes[0].id, root);
  assert.equal(node(a), undefined);
});

test('Oater card completion readies only the next sibling in its case', async t => {
  const { add, send, read } = await fixture(t, 'oater');
  const process = await add('process', 'Orders');
  const order = await add('case', '184', process);
  const other = await add('case', '185', process);
  const confirm = await add('card', 'Confirm', order);
  const unrelated = await add('card', 'Confirm', other);
  const deliver = await add('card', 'Deliver', order);
  await send({ op: 'transition', id: confirm, state: 'ready' });
  await send({ op: 'transition', id: confirm, state: 'done' });
  await send({ op: 'transition', id: confirm, state: 'done' }, 400);
  const { nodes } = await read();
  assert.deepEqual([confirm, deliver, unrelated].map(id => nodes.find(n => n.id === id).state),
    ['done', 'ready', 'queued']);
});

test('named tree uses its own guide, preserving GTD transition rules',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'athena-guide-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const trees=treeStore(dir);
  for (const name of ['Research','GTD']) {
    mkdirSync(path.join(dir,name));
    writeFileSync(path.join(dir,name,'AGENT.md'),'Rules for '+name);
  }
  assert.ok(trees.workflows().includes('research'));
  assert.equal(trees.read('research').definition.instructions,'Rules for Research');
  const {id}=trees.apply('research',{op:'add',revision:0,title:'Paper',type:'branch'});
  trees.apply('research',{op:'add',revision:1,parent:id,title:'Read',type:'item'});
  assert.equal(treeStore(dir).read('research').nodes[1].parent,id);
  assert.equal(trees.read('gtd').definition.instructions,'Rules for GTD');
  assert.throws(()=>trees.apply('gtd',{op:'add',revision:0,title:'Paper',type:'branch'}),/Unknown node type/);
});

test('Atlas workspace tree guides override a stale runtime copy only for that instance',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'athena-guide-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const root=path.join(dir,'apps'),live=path.join(dir,'profile','trees');
  const gtd=path.join(root,'athena','trees','GTD');
  for(const folder of [gtd,path.join(live,'GTD')]){
    mkdirSync(folder,{recursive:true});
    writeFileSync(path.join(folder,'AGENT.md'),'Original');
  }
  const store=treeStore(live,undefined,root);
  for(const guide of ['Edited','Edited again']){
    writeFileSync(path.join(gtd,'AGENT.md'),guide);
    assert.equal(store.readDefinition('gtd').instructions,guide);
    assert.equal(treeStore(live).readDefinition('gtd').instructions,'Original');
  }
  writeFileSync(path.join(gtd,'AGENT.md'),'');
  assert.throws(()=>store.readDefinition('gtd'),/Invalid tree/);
});
