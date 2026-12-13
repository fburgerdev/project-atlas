import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { followUpDay, reviewGtd, organizeImportedWaits } from '../lib/gtd-review.mjs';

const definition = JSON.parse(readFileSync(new URL('../workflows/gtd.json',import.meta.url)));
const project = {id:'p',title:'Pilot',type:'project',parent:null,state:'paused',details:{path:'Core/Projects/Pilot.md'}};
const wait = {id:'w',title:'An answer',type:'waiting-for',parent:null,state:'waiting',
  details:{person:'A',waitingOn:'Feedback. See [[Pilot]]',chaseBy:'10-12-2026 (asked 01-12-2026)'}};
const review = nodes => reviewGtd({nodes,revision:7,definition},'2026-12-13');

test('GTD review identifies relationships and missing conditions without mutating source records',()=>{
  const nodes=[project,wait,{...project,id:'two',title:'Other',details:{},condition:'Approval'},
    {...wait,id:'event',details:{trigger:'Launch',fields:{item:'Discuss [[Pilot|trial]] and [[Other]]'}}},
    {...wait,id:'closed',state:'resolved'}, {...wait,id:'old',archived:true}];
  const original=structuredClone(nodes);
  const result=review(nodes);
  assert.deepEqual(result.issues.missingCondition,['p']);
  assert.equal(result.currentRoots,4);
  assert.equal(result.waits.length,2);
  assert.deepEqual(result.waits[0],{id:'w',day:'2026-12-10',past:true,trigger:false,projects:['p']});
  assert.deepEqual(result.waits[1].projects,['p','two']);
  assert.equal(result.waits[1].trigger,true);
  assert.equal(result.waits[1].past,false);
  assert.deepEqual(nodes,original);
  assert.deepEqual(review(nodes),result);
  assert.ok(!JSON.stringify(result).includes('Feedback'));
});

test('aliases, repeated links and duplicate names never imply a move',()=>{
  const nodes=[project,{...project,id:'q',details:{}},wait];
  assert.deepEqual(review(nodes).waits[0].projects,['p','q']);
  const result=review([...nodes,{...wait,id:'w2',details:{...wait.details,
    waitingOn:'[[Core/Projects/Pilot.md#Status|Status]] [[Core/Projects/Pilot]]'}}]);
  assert.deepEqual(result.waits[1].projects,['p']);
});

test('review reports damaged branches and invalid states even if they are unreachable',()=>{
  const report=review([{...project,parent:'q',state:'active'},{...project,id:'q',parent:'p'},
    {...wait,parent:'missing',details:{chaseBy:'no date'}},{...wait,id:'other'}, {...wait,id:'other'}]);
  assert.deepEqual(report.issues.duplicateId,['other']);
  assert.deepEqual(report.issues.missingParent,['w']);
  assert.deepEqual(report.issues.cycle,['p']);
  assert.deepEqual(report.issues.activeWithoutAction,['p']);
  assert.deepEqual(report.issues.invalidParent,['p','q']);
  assert.deepEqual(report.issues.incompleteWait,['w']);
  assert.deepEqual(report.issues.unreadableDate,['w']);
});

test('only dates strictly before today count, including legacy dates with footnotes',()=>{
  for (const raw of ['10-12-2026\\*','10-12-2026*','2026-12-10','10-12-2026 (on request)'])
    assert.equal(followUpDay(raw),'2026-12-10');
  for (const raw of ['31-04-2026','yesterday','after 10-12-2026','2026-12-10 to 2026-12-14'])
    assert.equal(followUpDay(raw),undefined);
  assert.equal(review([{...wait,details:{...wait.details,chaseBy:'13-12-2026'}}]).waits[0].past,false);
});

test('only imported waits with one explicit project move, and manual corrections survive restart',()=>{
  const imported={...wait,details:{...wait.details,path:'Core/Waiting.md'}};
  const tree={revision:5,nodes:[project,{...project,id:'q',title:'Other',details:{}},imported,
    {...imported,id:'both',details:{...imported.details,item:'[[Other]]'}},
    {...imported,id:'moved',parent:'q'},{...wait,id:'manual'}]};
  assert.equal(organizeImportedWaits(tree,definition),true);
  assert.deepEqual(tree.waitLinkImport,{revision:5,moved:[{id:'w',project:'p'}]});
  assert.deepEqual(tree.nodes.slice(2).map(n=>n.parent),['p',null,'q',null]);
  imported.parent=null;
  assert.equal(organizeImportedWaits(tree,definition),false);
  assert.equal(imported.parent,null);
});
