import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {readConversation,forgetConversation} from '../server/conversation.js';

test('dated conversation keeps interleaved tools, events, references and timing across restart and append',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dated-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const meta={id:'a',title:'Review',createdAt:Date.parse('2026-09-01T22:30Z')};
  const rows=[{id:'m',role:'assistant',tier:'low',durationMs:5,parts:[
    {type:'tool',name:'A'},{type:'text',text:'Hi'},{type:'tool',name:'B'}]},
    {id:'e',event:true,files:[{id:'f'}]}];
  const load=()=>readConversation(root,meta,rows.map(r=>JSON.stringify(r)).join('\n'));
  assert.deepEqual(load(),rows);
  assert.deepEqual(load(),rows);
  rows.push({id:'c',role:'user',text:'Thanks'});
  assert.deepEqual(load(),rows);
  const dir=path.join(root,'2026','09');
  const folder=path.join(dir,fs.readdirSync(dir)[0]);
  assert.match(path.basename(folder),/^02 Review/);
  assert.doesNotMatch(fs.readFileSync(path.join(folder,'messages.jsonl'),'utf8'),/tool/);
  fs.appendFileSync(path.join(folder,'tools.jsonl'),'x');
  assert.throws(load,/checksum/);
  forgetConversation(root,meta);
  assert.deepEqual(fs.readdirSync(folder),['tools.jsonl']);
});
