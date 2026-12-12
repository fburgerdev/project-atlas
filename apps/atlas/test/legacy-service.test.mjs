import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { unitFile } from '../deploy-script.mjs';
import { inspectLegacyService } from '../legacy-service.mjs';
import { createTransferCoordinator } from '../transfer-coordinator.mjs';

const linux = {skip: process.platform !== 'linux'};
async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-unit-'));
  t.after(() => fs.rm(home,{recursive:true,force:true}));
  const manifest = JSON.parse(await fs.readFile(new URL('../../ktesios/atlas.json',import.meta.url)));
  const workdir = 'project-atlas/apps/ktesios';
  const unit = 'app-ktesios.service';
  const file = path.join(home,unit);
  const text = unitFile({name:'app-ktesios',manifest,port:manifest.port,about:'Private server files and their versions',workdir});
  await fs.writeFile(file,text);
  const state = {LoadState:'loaded',FragmentPath:file,ActiveState:'inactive',UnitFileState:'disabled',
    NeedDaemonReload:'no',MainPID:'0'};
  const actions = [];
  async function run(bin,args) {
    assert.equal(bin,'systemctl');
    assert.equal(args[0],'--user');
    if (args[1] === 'show') {
      assert.equal(args[2],unit);
      if (!await fs.stat(file).catch(() => null)) return {ok:false,out:'LoadState=not-found\n'};
      return {ok:true,out:Object.entries(state).map(e => e.join('=')).join('\n')};
    }
    actions.push(args.slice(1).join(' '));
    if (args[1] === 'disable') {
      const exited = once(child,'exit');
      child.send('stop');
      await exited;
      Object.assign(state,{ActiveState:'inactive',UnitFileState:'disabled',MainPID:'0'});
    }
    return {ok:true};
  }
  let child;
  async function start() {
    const cwd = path.join(home,workdir);
    await fs.mkdir(cwd,{recursive:true});
    await fs.writeFile(path.join(cwd,'server.mjs'),"process.once('message',()=>process.disconnect());process.send('ready');");
    child = fork('server.mjs',[],{cwd,execArgv:[],env:{HOME:home,PORT:String(manifest.port),KTESIOS_PORT:String(manifest.port)}});
    t.after(() => { if (child.connected) child.disconnect(); });
    await once(child,'message');
    Object.assign(state,{ActiveState:'active',MainPID:String(child.pid),UnitFileState:'enabled'});
  }
  const inspect = (extra={}) => inspectLegacyService({app:'ktesios',home,manifest,file,run,env:{},...extra});
  return {file,text,actions,state,inspect,start,run};
}

test('discovery leaves the old process running, reservation retires and backs up only the verified unit', linux, async t => {
  const {start,file,text,actions,state,inspect} = await fixture(t);
  await start();
  await assert.rejects(inspect({env:{KTESIOS_DATA:'/other'}}),/KTESIOS_DATA/);
  const legacy = await inspect();
  assert.equal(legacy.active,true);
  const pid = state.MainPID;
  state.MainPID = '999999';
  await assert.rejects(legacy.retire(),/changed during handover/);
  state.MainPID = pid;
  assert.deepEqual(actions,[]);
  assert.equal(await fs.readFile(file,'utf8'),text);
  await (await inspect()).retire();
  assert.deepEqual(actions,['disable --now app-ktesios.service','daemon-reload']);
  assert.equal(await fs.readFile(file+'.atlas-retired','utf8'),text);
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
});

test('refuse overrides, linked units, edits and stale systemd state', linux, async t => {
  const {state,file,text,actions,inspect} = await fixture(t);
  for (const [key,value] of Object.entries({DropInPaths:'local.conf',TriggeredBy:'custom.socket',
    NeedDaemonReload:'yes',FragmentPath:'/other',UnitFileState:'masked'})) {
    const previous = state[key];
    state[key] = value;
    await assert.rejects(inspect(),/Cannot verify/);
    if (previous) state[key] = previous;
    else delete state[key];
  }
  const legacy = await inspect();
  await fs.writeFile(file,text+'Environment=KTESIOS_DATA=/elsewhere\n');
  await assert.rejects(legacy.retire(),/Custom units/);
  await fs.rename(file,file+'.other');
  await fs.symlink(file+'.other',file);
  await assert.rejects(inspect(),/linked/);
  assert.deepEqual(actions,[]);
});

test('failed reload restores the guard and an already disabled unit can retry', linux, async t => {
  const {file,text,actions,inspect,run} = await fixture(t);
  const legacy = await inspect({run:(bin,args) => args[1]==='daemon-reload' ? {ok:false} : run(bin,args)});
  await assert.rejects(legacy.retire(),/reload/);
  assert.equal(await fs.readFile(file,'utf8'),text);
  await (await inspect()).retire();
  assert.deepEqual(actions,['daemon-reload']);
});

test('retirement follows durable agreement, is retryable, and precedes reserving the port', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-reserve-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const file = path.join(root,'journal.json');
  const message = {app:'ktesios',from:'a',to:'b',id:'01234567-1234-1234-1234-123456789abc',contract:'wrong'};
  const events = [];
  function prepare() {
    const coordinator = createTransferCoordinator({file,device:()=>'b',peers:()=>['a'],
      preflight:()=>({contract:'same',async beforeReserve() {
        assert.equal(JSON.parse(await fs.readFile(file)).apps.ktesios.phase,'prepared');
        events.push('retire');
        if (events.length === 1) throw Error('busy');
      }}),reserve:()=>events.push('reserve')});
    return coordinator.receive('a','prepare',message);
  }
  await assert.rejects(prepare(),/disagree/);
  assert.deepEqual(events,[]);
  message.contract = 'same';
  await assert.rejects(prepare(),/busy/);
  assert.deepEqual(await prepare(),{id:message.id,base:null,contract:'same'});
  assert.deepEqual(events,['retire','retire','reserve']);
});
