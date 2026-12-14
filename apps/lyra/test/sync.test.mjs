import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb} from '../server/db.js';
import * as queue from '../server/queue.js';
import * as library from '../server/library.js';
import {synchronizer} from '../server/sync.js';
import {outbox} from '../public/sync.js';
import {setImmediate as flush} from 'node:timers/promises';

const host = {id:'hub',receiver:'Hub'};
const route = {role:'host',host:'hub',receiver:'Hub'};
const song = name => ({...route,body:{uris:['spotify:track:'+name]},uri:'spotify:track:'+name,shuffle:false});
function fixture(t) {
  const db = openDb(':memory:');
  t.after(()=>db.close());
  queue.migrate(db);
  library.migrate(db);
  let time = 100000;
  const device = {id:'speaker',name:'Hub',volume_percent:12};
  const phone = {id:'pixel',name:'Android',type:'Smartphone'};
  const state = {device:phone,is_playing:true,item:{uri:'spotify:track:old'},shuffle_state:false};
  const calls = [];
  let worker, scheduled;
  const f = {state,calls,device,phone,db,devices:[device,phone],advance:ms=>time+=ms,
    restart() {
      worker = synchronizer({db,host,clock:()=>time,prepare:async()=>{},
        jobs:{cancel(){scheduled=null},later(fn,ms){scheduled={fn,ms}}},
        api:async(method,path,body)=>{
          if (method==='GET') return path.endsWith('devices') ? {devices:f.devices} : structuredClone(state);
          calls.push([method,path,body]);
          if (f.intercept && await f.intercept(method,path,body)) return;
          const url = new URL(path,'https://spotify.test');
          if (url.pathname==='/me/player/play') {
            state.device = f.devices.find(d=>d.id===url.searchParams.get('device_id'));
            if (body) state.item={uri:body.uris[0]};
            state.is_playing=true;
          }
          if (url.pathname==='/me/player/pause') state.is_playing=false;
          if (url.pathname==='/me/player') {state.device=f.devices.find(d=>d.id===body.device_ids[0]);state.is_playing=body.play;}
          if (url.pathname.endsWith('/volume')) state.device.volume_percent=Number(url.searchParams.get('volume_percent'));
        }});
    },
    post:(...ops)=>worker.accept({client:'abc',ops}),
    status:()=>worker.status('abc'),
    async tick(){assert.ok(scheduled);const {fn,ms}=scheduled; scheduled=null; time+=ms; await fn();},
  };
  f.restart();
  return f;
}

test('Hub owns accepted changes after phone closes, coalesces and verifies after a restart',async t=>{
  const f=fixture(t);
  const ops=[{...song('A'),seq:1,role:'local',android:true},{...song('B'),seq:2},{...song('C'),seq:3},
    {...route,volume:22,seq:4},{...route,volume:65,seq:5}];
  assert.equal(f.post(...ops).ack,5);
  assert.equal(f.post(ops[0]).ack,5);
  assert.equal(f.calls.length,0);
  f.restart();
  await f.tick();
  assert.equal(f.state.item.uri,'spotify:track:C');
  assert.equal(f.status().pending,true);
  f.restart();
  await f.tick();
  assert.equal(f.status().pending,true);
  await f.tick();
  assert.equal(f.status().pending,false);
  assert.equal(f.status().snapshot.device.volume_percent,65);
  assert.equal(f.calls.length,2);
  assert.ok(f.calls.every(([,p])=>p.includes('device_id=speaker')));
});

test('missing speaker, temporary failures and a lost acknowledgement recover without replay',async t=>{
  const f=fixture(t);
  f.devices=[];
  f.post({...song('rain'),seq:1});
  await f.tick();
  f.devices=[f.device];
  f.intercept=async()=>{
    f.state.device=f.device;
    f.state.item={uri:'spotify:track:rain'};
    throw Error('connection lost');
  };
  await f.tick();
  await f.tick();
  assert.equal(f.calls.length,1);
  assert.equal(f.status().pending,false);
});

test('a late command cannot clear a newer volume and a paused transfer remains paused',async t=>{
  const f=fixture(t);
  f.state.is_playing=false;
  f.post({...route,seq:1,volume:11});
  await f.tick();
  assert.equal(f.state.is_playing,false);
  f.intercept=async()=>{f.intercept=null; f.post({...route,seq:2,volume:71});};
  f.device.volume_percent=40;
  await f.tick();
  await f.tick();
  await f.tick();
  assert.equal(f.device.volume_percent,71);
  assert.equal(f.status().pending,false);
  assert.throws(()=>f.post({...route,seq:3,host:'moved'}),/moved/);
  assert.throws(()=>f.post({...route,seq:3,volume:130}),/volume/);
});

test('queue edits are atomic, deduplicated and likes converge to the last tap',async t=>{
  const f=fixture(t);
  const add={seq:1,queue:'add',item:{uri:'spotify:track:A'}};
  f.post(add);f.restart();f.post(add);
  assert.equal(f.status().items.length,1);
  f.post({seq:2,queue:'remove',id:-1},{seq:3,like:add.item.uri,liked:true},{seq:4,like:add.item.uri,liked:false});
  assert.equal(f.status().items.length,0);
  await f.tick();
  assert.deepEqual(f.calls.map(c=>c[0]),['DELETE']);
});

test('Android phone playback falls back to this browser and never another phone',async t=>{
  const f=fixture(t);
  f.devices.push({id:'web',name:'Lyra'});
  f.post({...song('x'),seq:1,role:'local',android:true,phone:'absent',browser:'web'});
  await f.tick();await f.tick();
  assert.equal(f.status().snapshot.device.id,'web');
  f.post({...song('y'),seq:2,role:'local',android:true,browser:'web'});
  await f.tick();await f.tick();
  assert.equal(f.status().snapshot.device.id,'pixel');
});

test('offline outbox survives reload, sends newest values and ignores a late response',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let disk;
  const store={get:()=>structuredClone(disk),set:(_,value)=>{disk=structuredClone(value);return true;}};
  let release;
  const old = new Promise(resolve=>release=resolve);
  const box=outbox(store,()=>{},()=>old);
  box.add(song('first'),{song:'first'});
  box.add(song('last'),{song:'last'});
  release(Response.json({ack:1,pending:false}));
  await flush();
  assert.equal(disk.view.song,'last');
  const reload=outbox(store,()=>{},async(_,opts)=>{
    assert.equal(JSON.parse(opts.body).ops.at(-1).uri,'spotify:track:last');
    return Response.json({ack:2,pending:true});
  });
  reload.wake();
  await flush();
  assert.equal(disk.ops.length,0);
  assert.equal(disk.waiting,true);
  assert.equal(disk.view.song,'last');
});

test('Spotify rate limits delay writes and an explicit pause supersedes a pending play',async t=>{
  const f=fixture(t);
  f.post({...song('A'),seq:1});
  f.intercept=async()=>{
    f.intercept=null;
    throw Object.assign(Error('limited'),{status:429,retryAfter:8000});
  };
  await f.tick();
  f.post({...route,seq:2,playing:false});
  await f.tick();
  await f.tick();
  assert.equal(f.status().pending,false);
  assert.equal(f.state.is_playing,false);
  assert.equal(f.calls.filter(([,p])=>p.includes('/play?')).length,1);
});

test('a stale device list or access failure cannot confirm playback',async t=>{
  const f=fixture(t);
  f.devices=[f.device,{...f.device,id:'duplicate'}];
  f.post({...song('A'),seq:1});
  await f.tick();
  assert.equal(f.calls.length,0);
  assert.equal(f.status().pending,true);
  f.devices=[f.device];
  f.intercept=async()=>{throw Object.assign(Error('denied'),{status:403});};
  await f.tick();
  assert.match(f.status().error,/403/);
  f.intercept=null;
  f.post({...song('B'),seq:2});
  await f.tick();await f.tick();
  assert.equal(f.status().snapshot.item.uri,'spotify:track:B');
});

test('a paused playlist survives a new speaker request with no playback restart',async t=>{
  const f=fixture(t);
  f.state.is_playing=false;
  f.post({...route,seq:1});
  await f.tick();
  await f.tick();
  assert.equal(f.status().pending,false);
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.calls[0][2],{device_ids:['speaker'],play:false});
});

test('a lost response to a relative skip does not skip two songs',async t=>{
  const f=fixture(t);
  f.state.progress_ms=12000;
  f.post({role:'active',skip:'next',seq:1});
  f.intercept=async()=>{
    f.state.item={uri:'spotify:track:next'};
    throw Error('timeout');
  };
  await f.tick();await f.tick();await f.tick();
  assert.equal(f.calls.length,1);
  assert.equal(f.status().pending,false);
});
