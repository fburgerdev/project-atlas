import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { clarificationKey, dismissalId } from '../../clarification-key.mjs';
import { treeStore } from '../lib/tree.mjs';
import { gtdOwner } from '../lib/gtd-owner.mjs';
import { projectTitle } from '../lib/project-request.mjs';
import { waitingServer } from '../lib/http.mjs';

const turn = { source:'hestia', threadId:'t', id:'hestia:t:m', kind:'turn', author:'user', ts:1234,
  text:'Create project Pilot', version:'r1' };
function setup(t, overrides = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'athena-project-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const trees = treeStore(dir);
  const read = () => trees.read('gtd');
  const apply = command => trees.apply('gtd', {revision:read().revision, ...command});
  const owner = (cursor, records) => gtdOwner({
    trees, boundary:async () => 'base', importGraph:async () => ({nodes:[]}),
    changes:async from => ({cursor:cursor || from, records:cursor && cursor !== from ? records : []}),
    assess:async () => assert.fail('Expected a deterministic decision'), ...overrides,
  });
  return { owner, trees, read, apply };
}

test('coding turns leave receipts without modifying work or surfacing old coding questions',async t=>{
  const {owner,trees,read} = setup(t);
  const code = {...turn,codingThread:true,replyTo:'earlier',text:'Change the calendar integration'};
  const service = owner('r1',[code]);
  await service.ready();
  trees.transaction('gtd',tree=>{
    tree.echo.requests.old = {id:'old',record:{...code,id:'hestia:t:old'},question:'Which integration?'};
    tree.echo.requests.normal = {id:'normal',record:turn,question:'Which project?'};
    return {};
  });
  await service.round();
  assert.deepEqual(read().nodes,[]);
  assert.deepEqual(service.work().requests.map(q=>q.id),['normal']);
  assert.ok(read().echo.requests.old);
  assert.deepEqual(Object.values(read().echo.evidence).map(e=>[e.id,e.outcome,e.affected]),[[code.id,'keep',[]]]);
  assert.equal(service.evidenceChildren('evidence').length,1);
});

test('direct creation accepts only a standalone user instruction and cannot resurrect removed work', async t => {
  for (const text of ['Create project called','Create project template', 'What if I create project X?',
    'Create project A and cancel B', '"Create project Demo"', 'Create project A\nFirst step', 'Create project in GitHub']) {
    assert.equal(projectTitle(text), null, text);
  }
  assert.equal(projectTitle('Please create a new Athena project named Zürich 2027.'), 'Zürich 2027');
  const { owner, trees, read, apply } = setup(t);
  const service = owner();
  const server = waitingServer(service, trees);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.drain());
  const post = (body, headers={}) => fetch('http://127.0.0.1:'+server.address().port+'/api/instructions',
    {method:'POST', headers:{'content-type':'application/json',...headers}, body:JSON.stringify(body)});
  assert.equal((await post(turn, {origin:'https://remote.test'})).status,403);
  for (const fields of [{author:'assistant'},{threadId:'other'},{automated:true},{codingThread:true},{id:'hestia:t:note'}]) {
    assert.equal((await post({...turn,...fields})).status,400);
  }
  assert.deepEqual(read().nodes,[]);
  await post(turn); // Response lost.
  const second = await (await post(turn)).json();
  assert.equal(second.state,'paused');
  assert.equal(second.replayed,true);
  await owner('r2',[{...turn, version:'r2'}]).round();
  assert.equal(read().nodes.length,1);
  assert.equal(service.work().requests[0].firstActionFor,second.id);
  assert.equal((await post({...turn,text:'Create project Another'})).status,409);
  apply({op:'remove',id:second.id});
  assert.equal((await post(turn)).status,409);
  await owner('r3',[{...turn, version:'r3'}]).round();
  assert.deepEqual(read().nodes,[]);
  assert.deepEqual(service.work().requests,[]);
});

test('first action answers target one project, survive restart and respect explicit pause conditions', async t => {
  const { owner, read, apply } = setup(t);
  const other = {...turn,id:'hestia:t:another'};
  const service = owner('r1',[turn,other]);
  await service.round();
  const [pilot, second] = read().nodes;
  assert.equal(pilot.title,second.title);
  assert.notEqual(pilot.id,second.id);
  assert.equal((await owner().instruct(turn)).id,pilot.id);
  const [first, skip] = service.work().requests;
  const reply = (question,choice,text) => ({...turn,kind:'clarification-answer',id:question.id,
    version:'r2',clarificationSource:'athena',clarificationId:question.id,choice,text});
  const answers = [reply(first,'text','Get approval'),reply(skip,'keep','keep')];
  await owner('r2',answers).round();
  await owner('r3',answers).round();
  assert.deepEqual(service.work().requests,[]);
  const project = id => read().nodes.find(n=>n.id===id);
  const step = read().nodes.at(-1);
  assert.equal(step.parent,pilot.id);
  assert.equal(project(pilot.id).state,'active');
  assert.equal(project(second.id).state,'paused');
  assert.equal(read().nodes.length,3);
  apply({op:'move',id:step.id,parent:second.id});
  assert.equal(project(pilot.id).state,'paused');
  assert.equal(project(second.id).state,'active');
  apply({op:'transition',id:step.id,state:'done'});
  assert.equal(project(second.id).state,'paused');
  apply({op:'transition',id:second.id,state:'paused',condition:'Budget approval'});
  apply({op:'add',type:'next-action',title:'Collect quote',parent:second.id});
  assert.equal(project(second.id).condition,'Budget approval');
  assert.equal(project(second.id).state,'paused');
  apply({op:'transition',id:pilot.id,state:'done'});
  assert.equal(project(pilot.id).state,'done');
});

test('a failed import pins the original boundary and the first action can accompany creation', async t => {
  let available = false;
  const { owner, read } = setup(t, {
    boundary:async()=>available ? 'later' : 'first',
    importGraph:async cursor=>{
      assert.equal(cursor,'first');
      if (!available) throw Error('Mnemo offline');
      return {nodes:[]};
    },
    assess:async()=>({outcome:'apply',reason:'Explicit action',commands:[
      {op:'add',type:'project',title:'Beta'}, {op:'add',type:'next-action',title:'Ask for the budget',parent:'$project'},
    ]}),
  });
  await assert.rejects(owner().ready(),/offline/);
  available = true;
  const service = owner('later',[{...turn,text:'Create project Beta and add a first action to ask for the budget'}]);
  await service.round();
  const [project,action] = read().nodes;
  assert.equal(action.parent,project.id);
  assert.equal(project.state,'active');
  assert.deepEqual(service.work().requests,[]);
  assert.equal(read().echo.boundary,'first');
});

test('invalid model operations roll back together and leave a question without blocking later work', async t => {
  const { owner, read } = setup(t, {
    assess:async()=>({outcome:'apply',reason:'Bad parent',commands:[
      {op:'add',type:'project',title:'Partial'}, {op:'add',type:'next-action',title:'Invalid',parent:'missing'},
    ]}),
  });
  const service = owner('r1', [{...turn,id:'hestia:t:note'},turn]);
  await service.round();
  assert.equal(read().echo.cursor,'r1');
  assert.deepEqual(read().nodes.map(n=>n.title),['Pilot']);
  assert.equal(service.work().requests.length,2);
});

test('first action clicks work immediately in either order with Echo and reject a conflicting second answer', async t => {
  const { owner, read, apply } = setup(t);
  const service = owner();
  const project = await service.instruct(turn);
  const makeAnswer = (card,id,choice) => ({...turn, threadId:id, id:'hestia:'+id+':answer', kind:'clarification-answer',
    clarificationId:card.id, clarificationSource:'athena', text:choice === 'keep' ? 'keep' : 'Find a venue', choice});
  const first = makeAnswer(service.work().requests[0],'card1','text');
  const result = await service.instruct(first);
  assert.equal(result.id, project.id);
  assert.equal(result.state,'active');
  assert.equal(result.replayed,false);
  assert.equal((await owner().instruct(first)).replayed,true);
  await owner('r2',[{...first,version:'r2'}]).round();
  assert.equal(read().nodes.length,2);
  assert.deepEqual(service.work().requests,[]);
  await assert.rejects(service.instruct({...first, text:'Another action'}), {status:409});
  await assert.rejects(service.instruct({...first, choice:'fulfilled'}), {status:400});

  const next = await service.instruct({...turn, id:'hestia:t:new'});
  const keep = makeAnswer(service.work().requests[0],'card2','keep');
  await owner('r3',[{...keep,version:'r3'}]).round();
  const replay = await owner().instruct(keep);
  assert.equal(replay.replayed,true);
  assert.equal(replay.state,'paused');
  assert.equal(replay.id,next.id);
  const stale = await service.instruct({...turn, id:'hestia:t:stale'});
  const late = makeAnswer(service.work().requests[0],'card3','text');
  apply({op:'add',type:'next-action',parent:stale.id,title:'Already acted'});
  await assert.rejects(service.instruct(late),{status:409});
  await owner('r4',[late]).round();
  assert.equal(read().nodes.filter(n=>n.parent===stale.id).length,1);
});

test('Echo dismissals apply only to the exact question shown, never as task text or a choice', async t => {
  const { owner, read, apply } = setup(t);
  const service = owner();
  const project = await service.instruct(turn);
  const [original] = service.work().requests;
  const receipt = question => ({
    ...turn, id:dismissalId(turn.threadId,clarificationKey(question)), text:'',
    kind:'clarification-dismissed', clarificationSource:'athena', clarificationId:question.id,
  });
  apply({op:'rename', id:project.id, title:'Updated project'});
  const [current] = service.work().requests;
  assert.notEqual(current.question, original.question);
  await owner('r2', [receipt(original), {...receipt(current),choice:'keep'},
    {...receipt(current),clarificationSource:'other'}]).round();
  assert.deepEqual(service.work().requests,[current]);
  assert.deepEqual(read().nodes.map(n=>n.title),['Updated project']);
});

test('confused follow-ups and old failed-command placeholders stay out of Hestia',async t=>{
  const {owner,trees,read}=setup(t,{assess:async()=>({outcome:'apply',reason:'Missing',
    commands:[{op:'transition',id:'unknown',state:'done'}]})});
  const message={...turn,text:'i dont understand whats happening here.',replyTo:{text:'Mark an action done?'}};
  const service=owner('r1',[message,{...turn,id:'hestia:t:x',text:'Something went wrong.'}]);
  await service.ready();
  trees.transaction('gtd',tree=>{
    tree.echo.requests.old={id:'old',record:message,question:'What should change in Athena for “'+message.text+'”?'};
    tree.echo.requests.orphan={id:'orphan',question:'What should change in Athena for “this”?'};
    return {};
  });
  await service.round();
  assert.deepEqual(service.work().requests,[]);
  assert.equal(read().echo.cursor,'r1');
  assert.equal(Object.keys(read().echo.evidence).length,2);
  assert.deepEqual(read().nodes,[]);
});

test('failed edits name the actual task and requested state without exposing IDs',async t=>{
  const {owner,apply}=setup(t,{assess:async()=>({outcome:'apply',reason:'Finish',commands:[
    {op:'transition',id:wait.id,state:'done'}]})});
  const wait=apply({op:'add',type:'waiting-for',title:'Signed offer'});
  const service=owner('r1',[{...turn,text:'Mark the signed offer done'}]);
  await service.round();
  const [q]=service.work().requests;
  assert.match(q.question,/Signed offer.*done/);
  assert.ok(!q.question.includes(wait.id));
});
