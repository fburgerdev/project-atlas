import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { request } from 'node:http';
import path from 'node:path';
import { waitingServer } from '../lib/http.mjs';
import { editTree, treeStore, workflowDirectory } from '../lib/tree.mjs';
import { dashboardService } from '../lib/dashboard.mjs';
import { gtdOwner } from '../lib/gtd-owner.mjs';

async function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'athena-dashboard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const directory = workflowDirectory(dir);
  const trees = treeStore(path.join(dir, 'trees'), directory);
  const counts = { reads: 0, polls: 0, answers: 0 };
  const service = {
    async ready() { counts.reads++; },
    async round() { counts.polls++; },
  };
  const options = { dir, trees, service, echoMinutes:3, settingsUrl: 'http://localhost:4700/#connections' };
  const dashboard = dashboardService(options);
  const server = waitingServer(service, trees, dashboard, undefined, 'owner@example.test');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { dir, directory, trees, service, dashboard, counts, options, url: 'http://127.0.0.1:' + server.address().port };
}

test('browser load reads the canonical tree and refresh shares a scheduled check', async t => {
  const { url, counts, dashboard, options, service, trees } = await fixture(t);
  const {id} = trees.apply('gtd',{op:'add',revision:0,type:'project',title:'Graph 1'});
  const first = await (await fetch(url + '/api/dashboard')).json();
  assert.equal(first.graph.nodes[0].title, 'Graph 1');
  assert.equal(first.graph.review.revision, first.graph.revision);
  assert.equal(first.graph.review.types['project / paused'],1);
  assert.deepEqual(first.graph.review.issues.missingCondition,[]);
  assert.ok(first.instructions.app.includes('Athena'));
  assert.ok(first.instructions.workflow);
  assert.deepEqual(first.errors, []);
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  service.round = () => { counts.polls++; started(); return new Promise(resolve => { release = resolve; }); };
  const scheduled = dashboard.round();
  await entered;
  const manual = dashboard.refresh();
  release();
  await Promise.all([scheduled, manual]);
  assert.deepEqual(counts, { reads: 2, polls: 1, answers: 0 });
  service.round = async () => { counts.polls++; };
  trees.apply('gtd',{op:'rename',revision:1,id,title:'Graph 3'});
  const fresh = await (await fetch(url + '/api/dashboard/refresh', { method: 'POST', headers: { origin: url } })).json();
  assert.equal(fresh.graph.nodes[0].title, 'Graph 3');
  assert.ok(fresh.changes.some(change => change.summary.includes('1 edited')));
  const reopened = await dashboardService(options).read();
  assert.match(reopened.lastChange.summary, /Updated Graph 3/);
  assert.equal(reopened.graph.revision,2);
  const last = fresh.connections.find(c=>c.name==='Echo');
  assert.equal(last.lastSuccess,last.checkedAt);
  service.round = async () => { throw Error('offline'); };
  const failed = await dashboardService(options).refresh();
  const echo = failed.connections.find(c=>c.name==='Echo');
  assert.equal(echo.status,'Check failed');
  assert.equal(echo.lastSuccess,last.checkedAt);
  assert.deepEqual(failed.lastChange,reopened.lastChange);
  assert.ok(reopened.changes.some(change => change.summary.includes('reconsidered answers')));
  for (const headers of [{ origin: 'https://other.test' }, { origin: 'null' }, { forwarded: 'for=test' },
    { 'x-forwarded-for': 'test' }, { host: 'evil.test' }, { 'sec-fetch-site': 'cross-site' }]) {
    const status = await new Promise((resolve, reject) => {
      request(url + '/api/dashboard/refresh', { method: 'POST', headers }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject).end();
    });
    assert.equal(status, 403, JSON.stringify(headers));
  }
  assert.equal((await fetch(url + '/api/trees/gtd', { headers: { origin: url } })).status, 403);
  assert.equal(counts.polls, 2);
});

test('offline graph and failed feed preserve other panels and answer reconsideration', async t => {
  const { options, service, directory } = await fixture(t);
  await dashboardService(options).read();
  writeFileSync(path.join(directory, 'gtd.json'), 'broken');
  service.round = async () => { throw Error('unreachable'); };
  const offline = dashboardService(options);
  const payload = await offline.refresh();
  assert.deepEqual(payload.graph, { source: 'Athena', nodes: [] });
  assert.ok(payload.instructions.app);
  assert.equal(payload.errors.length, 3);
  assert.ok(payload.changes.some(change => change.summary.includes('Loaded 0')));
  const echo = payload.connections.find(c => c.name === 'Echo');
  assert.equal(echo.status,'Check failed');
  assert.equal(echo.minutes,3);
  assert.ok(Number.isFinite(Date.parse(echo.checkedAt)));
});

test('active definition edits survive startup alongside existing trees and overrides', async t => {
  const { dir, directory, trees, dashboard } = await fixture(t);
  trees.apply('gtd', { revision: 0, op: 'add', type: 'project', title: 'Local project' });
  const file = path.join(directory, 'gtd.json');
  const definition = JSON.parse(readFileSync(file, 'utf8'));
  definition.instructions = 'Changed locally';
  writeFileSync(file, JSON.stringify(definition));
  assert.equal(workflowDirectory(dir), directory);
  assert.equal(workflowDirectory(dir, 'custom-directory'), 'custom-directory');
  assert.equal(trees.read('gtd').nodes.length, 1);
  assert.equal((await dashboard.read()).instructions.workflow, definition.instructions);
});

test('upgrade only the old bundled GTD definition, then retry an area defer once', async t => {
  const { dir, directory, trees } = await fixture(t);
  const file = path.join(directory,'gtd.json');
  const backup = path.join(dir,'gtd-before-area-parents.json');
  const legacy = JSON.parse(readFileSync(file,'utf8'));
  delete legacy.types['waiting-for'].manualTransitions;
  for (const type of ['next-action','waiting-for']) legacy.types[type].parents = [null,'project'];
  writeFileSync(file,JSON.stringify({...legacy,instructions:'Local rules'}));
  workflowDirectory(dir);
  assert.deepEqual(trees.readDefinition('gtd').types['waiting-for'].parents,[null,'project']);
  const original = JSON.stringify(legacy);
  writeFileSync(file,original);
  const owner = gtdOwner({trees,boundary:async()=>'base',importGraph:async()=>({nodes:[
    {id:'area',type:'area',title:'Sales',parent:null},
  ]})});
  await owner.ready();
  const command = {threadId:'demo',operationId:'legacy-1',project:'Sales',text:'Review the figures'};
  assert.throws(()=>owner.act('defer',command),/Invalid parent/);
  workflowDirectory(dir);
  assert.equal(readFileSync(backup,'utf8'),original);
  assert.deepEqual(trees.readDefinition('gtd').types['waiting-for'].parents,[null,'area','project']);
  const receipt = owner.act('defer',command);
  workflowDirectory(dir);
  assert.deepEqual(owner.act('defer',command),receipt);
  assert.deepEqual(owner.actions().actions.map(a=>a.project),['Sales']);
  writeFileSync(file,original);
  writeFileSync(backup,'{}');
  assert.throws(()=>workflowDirectory(dir),/verify/);
  assert.equal(readFileSync(file,'utf8'),original);
});

test('only a manual correction can reopen a resolved wait and older evidence cannot close it again',async t=>{
  const { dir,directory,trees,url } = await fixture(t);
  const file = path.join(directory,'gtd.json');
  const prior = JSON.parse(readFileSync(file,'utf8'));
  delete prior.types['waiting-for'].manualTransitions;
  const backup = path.join(dir,'gtd-before-wait-correction.json');
  writeFileSync(file,JSON.stringify({...prior,instructions:'Local rules'}));
  workflowDirectory(dir);
  assert.equal(trees.readDefinition('gtd').types['waiting-for'].manualTransitions,undefined);
  const original = JSON.stringify(prior);
  writeFileSync(file,original);
  workflowDirectory(dir);
  assert.equal(readFileSync(backup,'utf8'),original);
  let version = 'one', ts = 1;
  const owner = gtdOwner({trees,boundary:async()=>'base',
    importGraph:async()=>({nodes:[{id:'w',title:'Shipment',type:'waiting-for',parent:null}]}),
    changes:async()=>({cursor:version,records:[{source:'whatsapp',kind:'message',author:'contact',
      text:'Delivered',id:version,version,ts}]}),
    assess:async()=>({outcome:'apply',reason:'Delivery',commands:[{op:'transition',id:'w',state:'resolved'}]})});
  await owner.round();
  const {nodes,definition,revision,echo} = trees.read('gtd');
  assert.equal(nodes[0].state,'resolved');
  const command = {revision,op:'transition',id:'w',state:'waiting',manual:true};
  assert.throws(()=>editTree(nodes,definition,command),/Invalid state transition/);
  const response = await fetch(url+'/api/trees/gtd',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(command)});
  assert.equal(response.status,200);
  const reopened = trees.read('gtd');
  assert.deepEqual(reopened.nodes,[{...nodes[0],state:'waiting'}]);
  assert.deepEqual(reopened.echo.evidence,echo.evidence);
  assert.ok(reopened.waitReopenedAt.w > 1);
  assert.throws(()=>trees.apply('gtd',command),/latest revision/);
  version = 'two';
  await owner.round();
  assert.equal(trees.read('gtd').nodes[0].state,'waiting');
  version = 'three';
  ts = reopened.waitReopenedAt.w+1;
  await owner.round();
  assert.equal(trees.read('gtd').nodes[0].state,'resolved');
});

test('the verified Hub owner can view the dashboard without remote tree command access',async t => {
  const {url} = await fixture(t);
  const headers = {forwarded:'for=unknown','tailscale-user-login':'owner@example.test'};
  assert.equal((await fetch(url+'/api/dashboard',{headers})).status,200);
  assert.equal((await fetch(url+'/api/dashboard/refresh',{method:'POST',headers})).status,200);
  assert.equal((await fetch(url+'/api/trees/gtd',{headers})).status,403);
  headers['tailscale-user-login'] = 'other@example.test';
  assert.equal((await fetch(url+'/api/dashboard',{headers})).status,403);
});

test('show Hermes results during a slow Echo review without claiming a completed pass', async t => {
  const {trees, options} = await fixture(t);
  let release;
  const gate = new Promise(resolve=>{ release=resolve; });
  const service = gtdOwner({trees,boundary:async()=>'base',importGraph:async()=>({nodes:[]}),
    changes:async cursor=>{ await gate; return {cursor,records:[]}; },
    pollHermes:async()=>({gmailAllowed:true})});
  const dashboard = dashboardService({...options,service});
  const run = dashboard.round();
  await new Promise(resolve=>setImmediate(resolve));
  const during = (await dashboard.read()).connections;
  const echo = during.find(c=>c.name==='Echo'), hermes = during.find(c=>c.name==='Hermes');
  release();
  await run;
  assert.equal(echo.status,'Checking');
  assert.equal(echo.checkedAt,undefined);
  assert.equal(hermes.status,'Last check succeeded');
  assert.ok(hermes.checkedAt);
  assert.equal(service.progress(),undefined);
  const after = (await dashboard.read()).connections;
  assert.equal(after.find(c=>c.name==='Hermes').lastSuccess,hermes.checkedAt);
  assert.equal(after.find(c=>c.name==='Echo').status,'Last check succeeded');
});

test('a transient Windows file lock retries the identical atomic replacement and propagates permanent errors', async () => {
  const {replaceSnapshot} = await import('../lib/replace.mjs');
  const busy = Object.assign(new Error('busy'),{code:'EPERM'});
  let calls = 0;
  replaceSnapshot('gtd.json',(from,to)=>{
    assert.equal(from,'gtd.json.tmp');
    assert.equal(to,'gtd.json');
    if (!calls++) throw busy;
  },'win32');
  assert.equal(calls,2);
  calls = 0;
  assert.throws(()=>replaceSnapshot('gtd.json',()=>{ calls++; throw busy; },'win32'),busy);
  assert.equal(calls,6);
  calls = 0;
  assert.throws(()=>replaceSnapshot('gtd.json',()=>{ calls++; throw busy; },'linux'),busy);
  assert.equal(calls,1);
});
