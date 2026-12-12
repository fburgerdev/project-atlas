import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import express from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { publishEcho } from '../../atlas/echo-publish.mjs';
import { readEchoChanges } from '../../atlas/echo-diff.mjs';
import { createEchoJob, renderDataHomeEcho } from '../../mnemo/lib/echo-run.mjs';
import { treeStore } from '../../athena/lib/tree.mjs';
import { gtdOwner } from '../../athena/lib/gtd-owner.mjs';
import { echoClient } from '../../athena/lib/echo-client.mjs';
import { waitingServer } from '../../athena/lib/http.mjs';

test('a saved conversation reaches the persistent Athena owner independently of Update Brain', {timeout:90000}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'conversation-cutover-'));
  const vault = path.join(dir,'apps','mnemo'), atlasDir = path.join(dir,'atlas');
  const remote = path.join(dir,'echo.git'), cacheDir = path.join(atlasDir,'echo-published.git');
  const treesDir = path.join(dir,'trees');
  const git = (...args) => execFileSync('git',args,{cwd:dir,windowsHide:true,stdio:'pipe'});
  const treePath = path.join(vault,'Core','Projects','Original.md');
  await fs.mkdir(path.dirname(treePath),{recursive:true});
  await fs.writeFile(treePath,'Original project');
  await fs.mkdir(atlasDir);
  git('init','--bare','-b','main',remote);
  git('init',vault);
  git('-C',vault,'add','.');
  git('-C',vault,'-c','user.name=Fixture','-c','user.email=test@example.test','commit','-m','Baseline');
  process.env.APP_AI_DATA = path.join(dir,'hestia');
  const { loadConfig } = await import('../server/config.js');
  const config = loadConfig();
  const store = await import('../server/store.js');
  const { registerEchoExport, observeSaves } = await import('../server/echo.js');
  const { setSecrets } = await import('../server/secrets.js');
  const brain = await import('../server/brain.js');
  brain.initBrain({...config,brainDir:vault,brainRepo:'fixture/vault',vaultAtlas:false,protectedPaths:[]});
  setSecrets(new Map([['sample','private-value']]));
  const signals = new EventEmitter();
  const app = express();
  registerEchoExport(app, req=>req.hostname==='127.0.0.1');
  const hestia = app.listen(0,'127.0.0.1');
  await once(hestia,'listening');
  const atlas = http.createServer(async (req,res) => {
    if (req.method === 'POST' && req.url === '/api/echo/dirty') {
      res.writeHead(202).end(JSON.stringify(job.changed()));
      signals.emit('dirty');
      return;
    }
    try { res.end(JSON.stringify(await readEchoChanges(cacheDir,new URL(req.url,'http://localhost')))); }
    catch (error) { res.writeHead(error.statusCode || 500).end(error.message); }
  });
  let server;
  t.after(async () => {
    if (server?.listening) await server.drain();
    for (const listener of [atlas,hestia]) await new Promise(resolve=>listener.close(resolve));
    await fs.rm(dir,{recursive:true,force:true,maxRetries:10});
  });
  await new Promise(resolve=>atlas.listen(0,'127.0.0.1',resolve));
  const get = async (base,route) => {
    const res = await fetch(new URL(route,base));
    assert.equal(res.status,200,route);
    return res.json();
  };
  const assessed = [];
  const client = echoClient({atlas:'http://127.0.0.1:'+atlas.address().port,get,model:async (_, {record}) => {
    assessed.push(record);
    const action = record.confirmation?.line || record.replyTo?.text;
    assert.equal(record.replyTo.author,'assistant');
    assert.equal(record.author,'user');
    assert.equal(record.project,'Office');
    assert.equal(typeof record.ts,'number');
    return {outcome:'apply',reason:'Confirmed in conversation',commands:[{op:'add',type:'next-action',title:action}]};
  }});
  const trees = treeStore(treesDir);
  const owner = gtdOwner({trees,...client,importGraph:async()=>({nodes:[]})});
  server = waitingServer(owner, trees);
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const wakes = [];
  let time = 0;
  const hestiaUrl = 'http://127.0.0.1:'+hestia.address().port;
  const job = createEchoJob({now:()=>time,publish:()=>publishEcho(output=>renderDataHomeEcho(dir,output,()=>get(hestiaUrl,'/api/echo/export')),
    {cacheDir,remote,validate:async()=>{}}),wake:async sha=>{
      const res = await fetch('http://127.0.0.1:'+server.address().port+'/api/echo/wake',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify({revision:sha})});
      assert.equal(res.status,200);
      wakes.push(sha);
    }});
  process.env.ATLAS_URL = 'http://127.0.0.1:'+atlas.address().port;
  const startup = once(signals,'dirty');
  observeSaves({});
  await startup;
  await job.tick();
  await owner.round();
  const saved = once(signals,'dirty');
  const thread = store.createThread({title:'Click only',project:'Office'});
  const assistant = (id,text) => store.appendMessage(id,{role:'assistant',parts:[{type:'text',text}]});
  const ask = assistant(thread.id,'Call private-value?');
  store.appendMessage(thread.id,{role:'user',auto:true,event:true,confirm:{answer:'yes',mid:ask.id,group:'Office private-value',
    line:'Call private-value'},text:'Clicked yes'});
  const typed = store.createThread({title:'Typed answer',project:'Office'});
  assistant(typed.id,'Book meeting');
  store.appendMessage(typed.id,{role:'user',auto:true,text:'Automated startup'});
  store.appendMessage(typed.id,{role:'user',event:true,text:'App event'});
  store.appendMessage(typed.id,{role:'user',text:'Yes'});
  await saved;
  assert.equal((await job.tick()).queued,true);
  time += 300000;
  const changed = await job.tick();
  assert.equal(changed.same,false);
  assert.equal(wakes.length,2);
  assert.deepEqual(assessed,[]);
  await owner.round();
  assert.deepEqual(assessed.map(r=>r.text).sort(),['Clicked yes','Yes']);
  const click = assessed.find(r=>r.confirmation);
  assert.deepEqual(click.confirmation,{mid:ask.id,answer:'yes',line:'Call {{secret:sample}}',group:'Office {{secret:sample}}'});
  assert.doesNotMatch(JSON.stringify(assessed),/private-value/);
  const persisted = treeStore(treesDir).read('gtd');
  assert.equal(persisted.echo.cursor,changed.sha);
  assert.deepEqual(persisted.nodes.map(n=>n.title).sort(),['Book meeting','Call {{secret:sample}}']);
  time += 300000;
  assert.deepEqual(await job.tick(),{idle:true});
  job.changed();
  assert.equal((await job.tick()).same,true);
  assert.equal(wakes.length,2);

  // Exercise the final filing boundary even if a writer stages an unauthorized new project.
  await fs.writeFile(treePath,'Attempted rename');
  const newPath = path.join(path.dirname(treePath),'Unauthorized.md');
  await fs.writeFile(newPath,'New project');
  git('-C',vault,'add','.');
  assert.equal(await brain.commitAndPush({subject:'Fixture',body:''}),null);
  assert.equal(await fs.readFile(treePath,'utf8'),'Original project');
  await assert.rejects(fs.stat(newPath),{code:'ENOENT'});
  assert.deepEqual(treeStore(treesDir).read('gtd'),persisted);
});
