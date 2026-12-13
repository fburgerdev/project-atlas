import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanup, freePort, until } from './helpers.mjs';
import { renderDataHomeEcho } from '../../mnemo/lib/echo-run.mjs';
import { publishEcho } from '../../atlas/echo-publish.mjs';
import { readEchoChanges } from '../../atlas/echo-diff.mjs';

test('Update Brain reads published app changes, retries the same failed batch and can still file during an Echo outage', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'mnemo-echo-inbox-'));
  const vault = path.join(root,'vault.git');
  const seed = path.join(root,'seed');
  const remote = path.join(root,'echo.git');
  const cacheDir = path.join(root,'echo-cache.git');
  const data = path.join(root,'inbox');
  const git = (...args) => execFileSync('git', ['-c','user.name=Test','-c','user.email=test@example.com',...args],{cwd:root,stdio:'pipe'});
  const write = async (name, value) => {
    const file = path.join(root,name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,typeof value === 'string' ? value : JSON.stringify(value));
  };
  git('init','--bare','-b','main',vault);
  git('init','--bare','-b','main',remote);
  git('clone',vault,seed);
  await write('seed/Core/Context.md','Seed');
  git('-C',seed,'add','.');
  git('-C',seed,'commit','-m','Initial vault');
  git('-C',seed,'push','origin','main');
  await write('apps/mnemo/Core/Context.md','Original');
  await write('apps/athena/workflows/gtd.json',{types:{project:{parents:[null]}}});
  const change = state => write('apps/athena/trees/gtd.json',{nodes:[
    {id:'p',title:'Pilot',type:'project',state,details:{text:'OMIT'}},
  ]});
  await change('active');
  const publish = () => publishEcho(out=>renderDataHomeEcho(root,out),{remote,cacheDir});
  const baseline = await publish();
  let offline = false;
  const atlas = http.createServer(async (req,res) => {
    if (offline) return res.writeHead(503).end('OMIT');
    try {
      res.end(JSON.stringify(await readEchoChanges(cacheDir,new URL(req.url,'http://fixture'))));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve=>atlas.listen(0,'127.0.0.1',resolve));
  const port = await freePort();
  const base = 'http://127.0.0.1:'+port;
  await write('inbox/config.json',{cards:{auto:false},atlas:{url:'http://127.0.0.1:'+atlas.address().port}});
  const app = spawn(process.execPath,['server/index.js'],{
    cwd:fileURLToPath(new URL('../',import.meta.url)),stdio:'ignore',
    env:{ ...process.env, APP_AI_DATA:data, APP_AI_PORT:String(port), APP_AI_FAKE:'1', APP_AI_FAKE_SPEED:'0.03',
      APP_AI_DATA_REPO:'', APP_AI_BRAIN_REPO:vault, ATLAS_URL:'' },
  });
  t.after(async()=>{ await cleanup(root,[app]); await new Promise(resolve=>atlas.close(resolve)); });
  const get = async route=>(await fetch(base+route)).json();
  const state = () => get('/api/state');
  const press = async () => (await fetch(base+'/api/brain/extract',{
    method:'POST',headers:{'content-type':'application/json'},body:'{}',
  })).json();
  async function run() {
    const previous = (await state()).brain.last?.id;
    const out = await press();
    assert.equal(out.started,true,out.reason);
    return until(async()=>{
      const {brain} = await state();
      return !brain.running && brain.last && brain.last.id !== previous && brain.last;
    },'Brain run completed');
  }
  await until(async ()=>(await state()).brain.brain.ready,'vault ready');
  assert.equal((await state()).brain.echoEnabled,true);
  assert.equal((await press()).started,false);
  assert.equal((await state()).settings.echoKnowledge.revision,baseline.sha);

  // The GTD status changed. The new calendar appointment's guest and notes
  // are not part of the knowledge review. No local conversation is needed.
  await change('paused');
  await write('apps/chronos/entries.json',{entries:[{id:'meet',start:new Date(Date.now()+86400000).toISOString(),title:'Pilot review',guests:['OMIT'],notes:'OMIT'}]});
  const paused = await publish();
  const first = await run();
  assert.equal(first.status,'updated',first.error);
  assert.equal(first.echoCount,2);
  const evidence = await fs.readFile(path.join(data,'extractions',first.id,'transcripts','Echo context.json'),'utf8');
  assert.doesNotMatch(evidence,/OMIT/);
  assert.deepEqual(JSON.parse(evidence).map(r=>r.title).sort(),['Pilot','Pilot review']);
  assert.equal((await state()).settings.echoKnowledge.revision,paused.sha);

  // A new knowledge note cannot trigger another model run.
  await write('apps/mnemo/Core/Context.md','Learned from Pilot');
  const knowledge = await publish();
  assert.equal((await press()).started,false);
  assert.equal((await state()).settings.echoKnowledge.revision,knowledge.sha);

  await write('inbox/notes-for-claude.md','BRAIN-BLOCK-TEST');
  await change('active');
  const active = await publish();
  const failed = await run();
  assert.equal(failed.status,'failed');
  assert.equal((await state()).settings.echoKnowledge.revision,knowledge.sha);
  await change('done');
  const done = await publish();
  offline = true;
  const retried = await run();
  assert.equal(retried.status,'updated',retried.error);
  assert.equal((await state()).settings.echoKnowledge.revision,active.sha);

  await write('inbox/notes-for-claude.md','Local context');
  const local = await run();
  assert.equal(local.status,'updated',local.error);
  assert.equal(local.echoDeferred,true);
  assert.equal((await state()).settings.echoKnowledge.revision,active.sha);
  const deferred = await press();
  assert.equal(deferred.started,false);
  assert.match(deferred.reason,/Echo is unavailable/);
  assert.doesNotMatch(deferred.reason,/OMIT/);
  offline = false;
  assert.equal((await run()).echoCount,1);
  assert.equal((await state()).settings.echoKnowledge.revision,done.sha);
});
