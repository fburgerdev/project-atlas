import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { assignedChatGPT, chatgptConnections } from '../chatgpt-connections.mjs';
import { createTransferCoordinator } from '../transfer-coordinator.mjs';

test('a ChatGPT override follows Hestia, and the destination must have the assigned account before the source stops', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(),'atlas-chatgpt-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const file = path.join(dir,'assignments.json');
  const hestiaDir = path.join(dir,'hestia');
  const fixture = path.join(hestiaDir,'node_modules','@openai','codex','bin');
  await mkdir(fixture,{recursive:true});
  await writeFile(path.join(fixture,'codex.js'),'');
  const director = {status:()=>({active:true}),run:fn=>fn()};
  const make = (name, probe) => chatgptConnections({file,profiles:path.join(dir,name),director,probe,hestiaDir});
  const hub = make('hub');
  const {accounts:[personal]} = await hub.policy({action:'add',name:'Personal',email:'personal@example.com'});
  const {accounts:[,other]} = await hub.policy({action:'add',name:'Other',email:'other@example.com'});
  await hub.policy({action:'default',id:personal.id});
  await hub.policy({action:'assign',id:other.id});

  let actual = {type:'chatgpt',email:personal.email};
  const laptop = make('laptop', async ({env}) => {
    assert.equal(env.CODEX_HOME,path.join(dir,'laptop',other.id));
    assert.equal(env.OPENAI_API_KEY,undefined);
    return actual;
  });
  let destination, stops = 0;
  const source = createTransferCoordinator({
    file:path.join(dir,'hub-transfer.json'),device:()=> 'hub',peers:()=>['laptop'],
    request:(_id,op,row)=>destination.receive('hub',op,row),
    preflight:async()=>({contract:assignedChatGPT(await hub.policy())}),
    stop:async()=>{stops++;},publish:async()=> 'a'.repeat(40),
  });
  destination = createTransferCoordinator({
    file:path.join(dir,'laptop-transfer.json'),device:()=> 'laptop',peers:()=>['hub'],
    preflight:async()=>({contract:await laptop.requireReady(await laptop.policy(),'laptop')}),
    reserve:async()=>{},apply:async()=>{},start:async()=>{},
  });

  await assert.rejects(source.move('hestia','laptop'), /Sign in to ChatGPT · Other on laptop/);
  const id = source.records().hestia.id;
  await mkdir(path.join(dir,'laptop',other.id),{recursive:true});
  await assert.rejects(source.move('hestia','laptop',id), /Sign in to ChatGPT · Other on laptop/);
  assert.equal(stops,0);
  actual = {type:'chatgpt',email:other.email};
  await source.move('hestia','laptop',id);
  assert.equal(stops,1);
  assert.equal(source.records().hestia.phase,'away');

  const after = await hub.policy({action:'remove',id:other.id});
  assert.equal(assignedChatGPT(after),'none');
  assert.equal(assignedChatGPT(await hub.policy({action:'assign',id:'default'})),personal.id);
});
