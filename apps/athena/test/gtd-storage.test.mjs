import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {compactImport} from '../lib/gtd-storage.mjs';
import {treeStore,workflowDirectory} from '../lib/tree.mjs';
import {gtdOwner} from '../lib/gtd-owner.mjs';

test('compact verified imports once and preserve evidence, overrides and complete action wording',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'athena-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const trees=treeStore(path.join(dir,'trees'),workflowDirectory(dir));
  const title='Ask the team to check the proposal, once the committee has approved the final draft.';
  const nodes=[
    {type:'area',id:'a',title:'Garden',details:{path:'Core/Areas/Garden.md',text:'repo: test/garden\nBackground'}},
    {type:'area',id:'b',title:'Office',details:{path:'Core/Areas/Office.md',text:'Retain'}},
    {type:'next-action',id:'n',title,state:'active',details:{path:'Core/Next Actions.md',line:'- '+title}},
    {type:'horizon-30000',id:'h',title:'Goals',details:{path:'Core/Horizons/Goals.md',text:'## Order\n1. [[Garden]] — grow\n## Other\n2. [[Office]]'}},
  ];
  trees.transaction('gtd',tree=>Object.assign(tree,{nodes,echo:{cursor:'old',requests:{}},hermes:{observed:{a:42}}}));
  const source=structuredClone(nodes);
  source[1].details.text='Changed';
  const migrate=()=>compactImport(trees,dir,async()=>({nodes:source}));
  await migrate();
  const after=trees.read('gtd');
  assert.equal(after.nodes[0].details.repo,'test/garden');
  assert.equal(after.nodes[0].details.text,undefined);
  assert.equal(after.nodes[1].details.text,'Retain');
  assert.deepEqual(after.nodes[3].details.order,['1. [[Garden]] — grow']);
  assert.deepEqual(after.hermes.observed,{a:42});
  assert.equal(after.nodes[2].title,'Ask the team to check the proposal');
  const owner=gtdOwner({trees});
  assert.equal(owner.actions().actions[0].text,title);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir,'gtd-before-compaction.json'))).nodes,nodes);
  assert.equal(await migrate(),undefined);
  trees.apply('gtd',{revision:after.revision,op:'rename',id:'n',title:'Revised'});
  assert.equal(owner.actions().actions[0].text,'Revised');
});
