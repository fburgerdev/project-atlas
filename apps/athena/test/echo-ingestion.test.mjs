import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { publishEcho } from '../../atlas/echo-publish.mjs';
import { readEchoChanges } from '../../atlas/echo-diff.mjs';
import { renderDataHomeEcho } from '../../mnemo/lib/echo-run.mjs';
import { consumer, consumers } from '../../echo-consumers.mjs';
import { treeStore } from '../lib/tree.mjs';
import { gtdOwner } from '../lib/gtd-owner.mjs';
import { echoClient,withReviewTools } from '../lib/echo-client.mjs';

test('scheduled Athena reads attributed Echo pages from Hestia and Hermes in order and updates the tree once', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'athena-ingest-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const cacheDir = path.join(root,'cache.git'), remote = path.join(root,'remote.git');
  execFileSync('git',['init','-q','--bare','-b','main',remote]);
  const put = async (name,data) => {
    const file = path.join(root,'apps',name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,JSON.stringify(data));
  };
  await fs.mkdir(path.join(root,'apps/mnemo/Core'),{recursive:true});
  await put('athena/workflows/demo.json',{types:{task:{parents:[null]}}});
  await put('athena/trees/demo.json',{nodes:['Find: a/b?','Find: a/b?','CON','..','🧭'.repeat(120)]
    .map((title,index)=>({id:String(index),title,type:'task'}))});
  const options = {cacheDir,remote};
  const base = await publishEcho(dir => fs.writeFile(path.join(dir,'README.md'),'Legacy'),options);
  let now = Date.now()+10000;
  const chat = {chat:'robin',replyContext:'professional',from:'Robin',fromMe:false,date:now+2,id:'in',text:'Here is the signed offer'};
  const messages = {in:chat,old:{...chat,id:'old',date:100},otp:{...chat,id:'otp',text:'Login code 123456'},
    out:{...chat,fromMe:true,id:'out',date:now+1,text:'Please send me the signed offer'}};
  await put('hermes/messages.json',{messages});
  const turn = {source:'hestia',threadId:'thread',kind:'turn',id:'user',ts:now,author:'user',text:'Add review to next actions'};
  const records = [turn,{...turn,id:'assistant',author:'assistant'},{...turn,id:'bot',automated:true}];
  const publish = () => publishEcho(output=>renderDataHomeEcho(root,output,async()=>({records})),options);
  const seen = [];
  const client = echoClient({sources:consumers.athena.sources,atlas:'fixture',get:async (_,route) => {
    const url = new URL(route,'http://fixture');
    if (url.pathname.endsWith('/diff')) {
      assert.equal(url.searchParams.get('audience'),'athena');
      url.searchParams.set('limit',1);
    }
    return readEchoChanges(cacheDir,url);
  },model:async (_, {record,nodes,tools,toolResults}) => {
    if (record.source==='hestia') {
      assert.ok(tools.some(t=>t.name==='list_work'));
      if (!toolResults.length) return {outcome:'tool',name:'list_work',arguments:{query:'Review'}};
      assert.equal(JSON.parse(toolResults[0].result).total,0);
    } else assert.equal(tools,undefined);
    seen.push([record.source,record.author]);
    const apply = command => ({outcome:'apply',reason:'Confirmed in fixture',commands:[command]});
    if (record.source === 'hestia') return apply({op:'add',type:'next-action',title:'Review'});
    if (record.author === 'user') return apply({op:'add',type:'waiting-for',title:'Robin — offer',person:'Robin',waitingOn:'Offer'});
    if (record.text.startsWith('Here')) return apply({op:'transition',id:nodes.find(n=>n.type==='waiting-for').id,state:'resolved'});
    return apply({op:'add',type:'project',title:'Unconfirmed'});
  }});
  const trees = treeStore(path.join(root,'trees'));
  client.assess=withReviewTools(client.assess,{context:client.context});
  const owner = gtdOwner({trees,...client,importGraph:async()=>({nodes:[]})});
  const tick = consumer('athena',root,async()=>{await owner.round();return trees.read('gtd').echo.cursor;},()=>now);
  await tick();
  assert.equal(trees.read('gtd').echo.cursor,base.sha);
  const updated = await publish();
  await tick();
  assert.deepEqual(seen,[]);
  now += 5 * 60_000 - 1;
  await tick();
  assert.deepEqual(seen,[]);
  now += 1;
  await Promise.all([tick(),tick()]);
  assert.deepEqual(seen,[['hestia','user'],['whatsapp','user'],['whatsapp','contact']]);
  assert.equal(trees.read('gtd').echo.cursor,updated.sha);
  assert.deepEqual(trees.read('gtd').nodes.map(n=>n.state),['active','resolved']);
  chat.text = 'Please start a project';
  await put('hermes/messages.json',{messages});
  turn.title = 'Renamed thread';
  await publish();
  await tick(true);
  await tick(true);
  assert.equal(seen.length,4);
  assert.equal(trees.read('gtd').nodes.length,2);
  assert.equal(owner.work().requests.length,1);
});
