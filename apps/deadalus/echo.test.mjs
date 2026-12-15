import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

async function replay(t, revisions, verify) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'daedalus-'));
  let revision;
  const atlas = http.createServer((req,res) => {
    const url = new URL(req.url,'http://localhost');
    res.end(JSON.stringify(url.pathname.endsWith('/revision') ? {revision} : {
      from:url.searchParams.get('from'),to:revision,nextCursor:null,
      changes:revisions[revision],
    }));
  }).listen(0,'127.0.0.1');
  await once(atlas,'listening');
  t.after(async()=>{atlas.close(); await fs.rm(dir,{recursive:true,force:true});});
  const read = async file => JSON.parse(await fs.readFile(path.join(dir,file),'utf8'));
  for (revision of Object.keys(revisions)) {
    const reservation = http.createServer().listen(0,'127.0.0.1');
    await once(reservation,'listening');
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    const proc = spawn(process.execPath,['server.mjs'],{cwd:import.meta.dirname,env:{
      ...process.env,PORT:String(port),ATLAS_APP_DATA:dir,DAEDALUS_BRAIN:'',MNEMO_VAULT:'',
      ATLAS_URL:'http://127.0.0.1:'+atlas.address().port,
    }});
    try {
      const base = 'http://127.0.0.1:' + port;
      for (let i=0;i<100;i++) {
        if ((await fetch(base+'/api/health').catch(()=>null))?.ok) break;
        await sleep(50);
      }
      assert.notEqual((await read('consumer.json').catch(()=>({}))).revision,revision);
      const response = await fetch(base+'/api/refresh',{method:'POST',
        headers:{'Content-Type':'application/json'},body:'{}'});
      assert.equal(response.status,200);
      assert.equal((await read('consumer.json')).revision,revision);
      await verify(revision,await read('threads.json'),(await read('echo-publication.json')).files);
    } finally {
      if (proc.exitCode === null) {
        const done = once(proc,'exit');
        proc.kill();
        await done;
      }
    }
    await fs.writeFile(path.join(dir,'consumer.json'),JSON.stringify({revision,started:0}));
  }
}

const record = {id:'doc',threadId:'thread',source:'hestia',kind:'artifact',title:'Example',
    name:'draft.md',working:'/api/threads/thread/artifact?name=draft.md',version:1};

test('deleting the last Hestia artifact removes its working link and feedback page on replay', async t => {
  await replay(t, {first:[{record,op:'add'}],second:[{record,op:'delete'}]}, (revision,threads,files) => {
    const count = revision === 'first' ? 1 : 0;
    assert.equal(Object.keys(threads).length,count);
    assert.equal(files.length,count);
  });
});

test('open drafts keep distinct user feedback across revisions without treating other voices as feedback', async t => {
  const turn = {source:'hestia',kind:'turn',threadId:record.threadId,artifactThread:true,author:'user'};
  const first = {...turn,id:'shorten',ts:1,text:'Shorten the opening.'};
  const second = {...turn,id:'keep',ts:2,text:'Keep the last paragraph.'};
  const add = record => ({op:'add',record});
  await replay(t, {
    draft: [add(record),add(first),
      add({...turn,id:'agent',author:'assistant',text:'Assistant suggestion'}),
      add({...turn,id:'event',author:'system',text:'App notice'}),
      add({...turn,id:'reply',source:'whatsapp',author:'contact',text:'Recipient praise'})],
    revised: [{op:'edit',record:{...record,version:2}},add(first),add(second)],
  }, (revision,threads,files) => {
    const [thread] = Object.values(threads);
    const expected = revision === 'draft' ? [first] : [first,second];
    assert.deepEqual(Object.keys(thread.feedback).sort(),expected.map(turn=>turn.id).sort());
    assert.equal(Object.keys(thread.artifacts).length,1);
    assert.equal(thread.artifacts.doc.version,revision === 'draft' ? 1 : 2);
    assert.equal(files.length,1);
    assert.equal(files[0].content.split('## Feedback\n')[1].trim(),expected.map(turn=>turn.text).join('\n\n'));
    assert.doesNotMatch(JSON.stringify(threads), /Assistant suggestion|App notice|Recipient praise/);
  });
});

test('evidence keeps every text version even when the working file disappears',async t=>{
  const versions=[1,2,3].map(v=>({v,author:v===3?'user':'assistant',ts:1788300000000+v,text:'Revision '+v}));
  await replay(t,{create:[{record:{...record,versions},op:'add'}],remove:[{record,op:'delete'}]},(_,threads,files)=>{
    const pages=files.filter(f=>f.path.startsWith('Artifacts/Documents/'));
    assert.equal(pages.length,4);
    assert.ok(pages.some(f=>f.content.includes('Revision 2')));
    assert.ok(pages.some(f=>f.content.includes('Intermediate')));
  });
});

test('fileless choices and Athena results replace a single example across replay and restart',async t=>{
  const advice={id:'hestia:t:advice-0',author:'system',automated:true,source:'hestia',threadId:'t',kind:'turn',
    ts:1000,text:'Wait for the signed copy.',decision:{revision:0,question:'Keep waiting?',status:'unanswered'}};
  const answered={...advice,decision:{...advice.decision,answer:'keep',status:'answered',result:'keep'}};
  const click={id:'click',threadId:'t2',ts:2000,source:'hestia',author:'user',kind:'turn',
    confirmation:{line:'Add review',answer:'yes'},replyTo:{author:'assistant',id:'proposal',text:'I recommend adding it.'}};
  const correction={...click,id:'correction',ts:3000,confirmation:{...click.confirmation,answer:''}};
  const add=record=>({op:'add',record});
  await replay(t,{first:[add(advice),add(click)],later:[add(correction),add(click),{op:'edit',record:answered}],
    again:[add(answered)]},(revision,threads,files)=>{
    assert.deepEqual(threads,{});
    assert.equal(files.length,2);
    const text=files.map(f=>f.content).join('\n');
    assert.match(text,/signed copy/);
    if(revision==='first') assert.match(text,/unanswered/);
    else {assert.match(text,/Athena result · keep/);assert.match(text,/withdrawn/);}
  });
});
