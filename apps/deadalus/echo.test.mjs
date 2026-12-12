import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

test('deleting the last Hestia artifact removes its working link and feedback page on replay', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'daedalus-'));
  const record = {id:'doc',threadId:'thread',source:'hestia',kind:'artifact',title:'Example',
    name:'draft.md',working:'/api/threads/thread/artifact?name=draft.md',version:1};
  let revision;
  const atlas = http.createServer((req,res) => {
    const url = new URL(req.url,'http://localhost');
    res.end(JSON.stringify(url.pathname.endsWith('/revision') ? {revision} : {
      from:url.searchParams.get('from'),to:revision,nextCursor:null,
      changes:[{record,op:revision === 'first' ? 'add' : 'delete'}],
    }));
  }).listen(0,'127.0.0.1');
  await once(atlas,'listening');
  t.after(async()=>{atlas.close(); await fs.rm(dir,{recursive:true,force:true});});
  const read = async file => JSON.parse(await fs.readFile(path.join(dir,file),'utf8'));
  for (revision of ['first','second']) {
    const proc = spawn(process.execPath,['server.mjs'],{cwd:import.meta.dirname,env:{
      ...process.env,PORT:'0',ATLAS_APP_DATA:dir,DAEDALUS_BRAIN:'',MNEMO_VAULT:'',
      ATLAS_URL:'http://127.0.0.1:'+atlas.address().port, DEADALUS_INTERVAL_MINUTES:'1',
    }});
    try {
      for (let i=0;i<100;i++) {
        if ((await read('consumer.json').catch(()=>({}))).revision === revision) break;
        await sleep(50);
      }
      assert.equal((await read('consumer.json')).revision,revision);
      const count = revision === 'first' ? 1 : 0;
      assert.equal(Object.keys(await read('threads.json')).length,count);
      assert.equal((await read('echo-publication.json')).files.length,count);
    } finally {
      if (proc.exitCode === null) {
        const done = once(proc,'exit');
        proc.kill();
        await done;
      }
    }
    await fs.writeFile(path.join(dir,'consumer.json'),JSON.stringify({revision,started:0}));
  }
});
