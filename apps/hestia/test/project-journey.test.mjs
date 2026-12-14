import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, freePort, until } from './helpers.mjs';
import { publishEcho } from '../../atlas/echo-publish.mjs';
import { readEchoChanges } from '../../atlas/echo-diff.mjs';
import { renderDataHomeEcho } from '../../mnemo/lib/echo-run.mjs';
import { echoClient } from '../../athena/lib/echo-client.mjs';
import { gtdOwner } from '../../athena/lib/gtd-owner.mjs';
import { treeStore } from '../../athena/lib/tree.mjs';
import { createServer } from 'node:http';
import { appRelays, forwardToWorker } from '../../atlas/app-relay.mjs';
import { waitingServer } from '../../athena/lib/http.mjs';

test('type a project in Hestia, answer its first-action card, then replay Echo after restart', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'atlas-journey-'));
  const services = [], children = [];
  t.after(async () => {
    await Promise.all(services.map(service => service.drain()));
    await cleanup(root, children);
  });
  const data = path.join(root, 'apps/hestia');
  const vault = path.join(root, 'apps/mnemo');
  const cacheDir = path.join(root, 'echo-cache.git');
  const remote = path.join(root, 'echo.git');
  await fs.mkdir(data, {recursive:true});
  await fs.mkdir(path.join(vault, 'Core'), {recursive:true});
  execFileSync('git', ['init','--bare','-q','-b','main',remote]);
  execFileSync('git', ['init','-q','-b','main',vault]);
  execFileSync('git', ['-C',vault,'-c','user.name=Test','-c','user.email=test@example.test','commit','--allow-empty','-qm','Initial']);
  const publish = owner => publishEcho(output => renderDataHomeEcho(root, output, owner), {cacheDir, remote});
  await publish();
  const trees = treeStore(path.join(root, 'athena/trees'));
  const start = model => gtdOwner({ trees, importGraph:async()=>({nodes:[]}), ...echoClient({
    get: async (_, route) => readEchoChanges(cacheDir, new URL(route,'http://fixture')),
    model: model || (async () => assert.fail('A precise instruction and card answer need no inference')),
  })});
  const owner = start();
  await owner.ready();
  const athena = waitingServer(owner, trees);
  services.push(athena);
  await new Promise(resolve => athena.listen(0, '127.0.0.1', resolve));
  // Two devices with only the authenticated peer transport stubbed.
  const receiver = createServer((req,res) => forwardToWorker(req,res,{port:athena.address().port,login:'example@test.invalid'}));
  await new Promise(resolve => receiver.listen(0,'127.0.0.1',resolve));
  let offline = false;
  const relays = appRelays({owner:()=>'hub',request:(_,options) => offline
    ? Promise.resolve(new Response('Offline',{status:503}))
    : fetch('http://127.0.0.1:'+receiver.address().port,options)});
  t.after(async () => {
    await relays.close();
    await new Promise(done=>{ receiver.close(done); receiver.closeAllConnections(); });
  });
  const relayPort = await freePort();
  await relays.set('athena',relayPort);
  const port = await freePort();
  await fs.writeFile(path.join(data, 'config.json'), JSON.stringify({
    brainRepo:vault, dataRepo:'', port, cards:{auto:false}, repair:{enabled:false},
  }));
  const base = 'http://127.0.0.1:' + port;
  const hestia = spawn(process.execPath, ['server/index.js'], {
    cwd:fileURLToPath(new URL('../', import.meta.url)), stdio:'ignore',
    env:{...process.env, APP_AI_FAKE:'1', APP_AI_DATA:data, APP_AI_PORT:String(port),
      APP_AI_DATA_REPO:'', APP_AI_BRAIN_REPO:vault, ATLAS_URL:'off',
      ATHENA_URL:'http://127.0.0.1:' + relayPort},
  });
  children.push(hestia);
  async function call(route, input) {
    const response = await fetch(base + '/api/' + route, input && {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(input),
    });
    assert.ok(response.ok, route + ' returned ' + response.status);
    return response.json();
  }
  await until(() => call('health'), 'Hestia is ready', 5000);
  const {thread} = await call('threads', {text:'Create project Pilot'});
  const view = await until(async () => {
    const result = await call('threads/'+thread.id);
    return result.thread.state === 'ready' && result;
  }, 'project confirmation', 5000);
  assert.match(view.messages.at(-1).parts[0].text, /Athena created .*Pilot.*paused/);
  const [project] = trees.read('gtd').nodes;
  assert.equal(project.state, 'paused');
  const card = await until(async () => (await call('state')).threads.find(t => t.card?.firstActionFor === project.id),
    'first-action card', 3000);
  assert.equal(card.kind, 'clarification');
  const review = 'threads/'+card.id+'/review';
  await Promise.all([call(review, {}),call(review, {})]);
  const opened = await until(async () => {
    const view = await call('threads/'+card.id);
    return view.thread.state === 'ready' && view;
  }, 'opening recommendation', 5000);
  assert.deepEqual(opened.messages.map(m=>m.role), ['assistant']);
  const exportThread = () => call('echo/export');
  await publish(exportThread);
  await owner.round();
  assert.equal(trees.read('gtd').nodes.length, 1);
  const answer = {choice:'text', text:'Request the signed brief'};
  const route = 'threads/'+card.id+'/clarification';
  const first = await call(route, answer);
  assert.equal(first.project?.state,'active',first.notice);
  assert.equal((await call(route, answer)).project?.replayed,true);
  assert.equal(trees.read('gtd').nodes.length, 2);
  await publish(exportThread);
  await start().round();
  await start().round();
  const tree = trees.read('gtd');
  assert.deepEqual(tree.nodes.map(n => [n.title,n.state,n.parent]), [
    ['Pilot','active',null], ['Request the signed brief','active',project.id],
  ]);
  assert.deepEqual(owner.work().requests, []);

  // A second question can be closed or deleted without answering. A
  // later project refreshes the same feed before the next Echo update.
  await call('threads', {text:'Create project Library'});
  const pending = await until(async () => (await call('state')).threads.find(t =>
    t.card?.question?.includes('Library')), 'another first-action question');
  const pendingPath = 'threads/' + pending.id;
  await call(pendingPath + '/review', {});
  assert.equal((await call(pendingPath + '/state', {state:'done'})).thread.state, 'done');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal((await call(pendingPath)).thread.state, 'done', 'a late opening recommendation cannot reopen the question');
  assert.equal((await call(pendingPath + '/state', {state:'ready'})).thread.state, 'ready');
  offline = true;
  const removed = await fetch(base + '/api/' + pendingPath, {method:'DELETE',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(removed.status, 200);
  assert.equal((await fetch(base + '/api/' + pendingPath)).status,404);
  assert.equal(owner.work().requests[0].id, pending.card.id);
  const receipts = (await exportThread()).records.filter(r=>r.threadId === pending.id);
  assert.deepEqual(receipts.map(r=>[r.kind, r.text, r.choice]), [['clarification-dismissed','',undefined]]);
  assert.ok(!JSON.stringify(receipts).includes('Library'));
  offline = false;
  await call('threads', {text:'Create project Archive'});
  await until(async () => (await call('state')).threads.some(t => t.card?.question?.includes('Archive')), 'new question');
  assert.ok(!(await call('state')).threads.some(t => t.card?.id === pending.card.id));
  await publish(exportThread);
  let reviews = 0;
  await start(async (_, {record,request}) => {
    reviews++;
    assert.equal(record.kind,'clarification-dismissed');
    assert.equal(request.id,pending.card.id);
    return {outcome:'apply',reason:'Unsupported guess',commands:[{op:'add',type:'someday',title:'Unrequested'}]};
  }).round();
  await start().round();
  assert.equal(reviews,1);
  assert.equal(trees.read('gtd').nodes.find(n=>n.title==='Library').state,'paused');
  assert.equal(trees.read('gtd').nodes.length,4);

  offline = true;
  const {thread:later} = await call('threads', {text:'Create project Delivery'});
  const missed = await until(async () => {
    const result = await call('threads/'+later.id);
    return result.thread.state === 'ready' && result;
  }, 'unconfirmed instruction', 5000);
  assert.match(missed.messages.at(-1).parts[0].text, /couldn’t confirm/);
  assert.equal(trees.read('gtd').nodes.length,4);
  offline = false;
  await publish(exportThread);
  await start().round();
  await start().round();
  assert.deepEqual(trees.read('gtd').nodes.filter(n=>n.title==='Delivery').map(n=>n.state),['paused']);
});
