import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {planDevice,githubMigration} from '../../../scripts/atlas-migration.mjs';
import {locationCards} from '../public/repos-view.js';

const git=(...args)=>execFileSync('git',args,{encoding:'utf8',stdio:'pipe'}).trim();
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value));

for (const hub of [false,true]) test('adopt '+(hub?'Hub':'laptop')+' and migrate both workspaces in place',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'atlas remap '));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const root=path.join(home,'.atlas-instances');
  const personal=path.join(home,'atlas');
  const oater=path.join(root,'oater');
  const checkout=path.join(home,'project-atlas');
  const setup={home,checkout,env:{ATLAS_INSTANCES_DIR:root,ATLAS_DATA:personal},
    svc:hub?{unit:'app-atlas.service',port:'4710'}:{}};
  const add=(dir,name,bare=false)=>{
    git('init','-q',...(bare?['--bare']:[]),dir);
    git('-C',dir,'remote','add','origin','git@github.com:'+name+'.git');
  };
  for (const [dir,owner,repo] of [[personal,'fburgerdev',checkout],[oater,'TheOater',path.join(oater,'project-atlas')]]) {
    add(repo,'fburgerdev/project-atlas');
    add(path.join(dir,'data-project-atlas'),owner+'/data-project-atlas');
    add(path.join(dir,'echo-published.git'),owner+'/atlas-echo',true);
    write(path.join(dir,'config.json'),{repo,appRepo:'fburgerdev/project-atlas',dataHome:owner+'/data-project-atlas',
      echoRepo:owner+'/atlas-echo',run:['athena'],...(dir===oater?{instance:'oater',ports:{atlas:14000}}:{director:{device:hub?'hub':'laptop'}})});
  }
  const journal=path.join(personal,'director.json');
  write(journal,{phase:'prepared'});
  assert.throws(()=>planDevice(setup),/Finish/);
  const state={phase:'stable',epoch:7,owner:'hub'};
  write(journal,state);
  git('-C',checkout,'remote','set-url','--push','origin','https://github.com/unknown/repo.git');
  assert.throws(()=>planDevice(setup),/Unexpected/);
  git('-C',checkout,'remote','set-url','--push','origin','https://github.com/fburgerdev/project-atlas.git');
  const changes=planDevice(setup);
  assert.equal(fs.existsSync(path.join(root,'personal')),false);
  for(const change of changes) change.apply();
  assert.deepEqual(planDevice(setup),[]);
  assert.deepEqual(read(journal),state);
  assert.equal(read(path.join(personal,'config.json')).director.device,hub?'hub':'laptop');
  assert.equal(read(path.join(oater,'config.json')).dataHome,'TheOater/project-atlas-data');
  assert.equal(git('-C',checkout,'remote','get-url','--push','origin'),'https://github.com/meet-project-atlas/project-atlas.git');
  assert.equal(git('-C',path.join(personal,'echo-published.git'),'remote','get-url','origin'),'git@github.com:fburgerdev/project-atlas-echo.git');
  const list=execFileSync(process.execPath,[path.resolve(import.meta.dirname,'../../../scripts/instance.mjs'),'list'],
    {encoding:'utf8',env:{...process.env,...setup.env}});
  assert.ok(list.includes('personal http://127.0.0.1:'+(hub?4710:4700)+'/'));
  assert.ok(list.includes('oater http://127.0.0.1:14000/'));
});

const examples = [['example/code','meet-project-atlas/code'],['example/data','example/new-data'],
  ['example/echo','example/new-echo'],['team/data','team/new-data'],['team/echo','team/new-echo']];
const mappings=examples.map(([from,to],i)=>[createHash('sha256').update(String(i)).digest('hex'),from,to]);

test('GitHub migration stops on a wrong ID or a public data repository before sending writes',()=>{
  let count=0;
  assert.throws(()=>githubMigration(true,([route])=>{
    count++;
    return {id:0,full_name:route};
  }),/Unexpected/);
  assert.equal(count,1);
  assert.throws(()=>githubMigration(true,([route])=>{
    const name=route.slice(6);
    return {id:examples.findIndex(([from])=>name===from),full_name:name,
      private:false,default_branch:'main',permissions:{admin:true}};
  },mappings),/Unexpected/);
});

test('only nonpublishing data and Echo checkouts get a warning, with the current publisher when known',()=>{
  const repos=Object.fromEntries(['app','data','echo'].map(id=>[id,{available:true,folder:id}]));
  const html=locationCards([{device:'laptop',director:false,repos},{device:'hub',director:true,repos}]);
  assert.equal(html.match(/Inactive for publication/g).length,2);
  assert.match(html,/hub publishes this repository/);
  assert.match(html,/Local apps may still use files here/);
  assert.match(locationCards([{device:'laptop',director:false,repos}]),/Publisher unverified/);
});

test('GitHub migration verifies all destinations and retries only unfinished operations',()=>{
  const names=new Map(examples.map(([from],i)=>[i,from]));
  const writes=[];
  const api=([route,method,url,,field])=>{
    if(route==='orgs/meet-project-atlas') return {id:367843514};
    if(route==='-X') {
      const current=url.slice(6).replace(/\/transfer$/,'');
      const [id]=[...names].find(([,name])=>name===current);
      const [owner,name]=current.split('/');
      const next=field.split('=')[1];
      writes.push(method);
      names.set(id,method==='POST'?next+'/'+name:owner+'/'+next);
      return {};
    }
    const id=[...names].find(([,name])=>name===route.slice(6))?.[0];
    if(id===undefined) throw Error('moved');
    return {id,full_name:names.get(id),private:id!==0,default_branch:'main',permissions:{admin:true}};
  };
  githubMigration(false,api,mappings);
  assert.deepEqual(writes,[]);
  githubMigration(true,api,mappings);
  githubMigration(true,api,mappings);
  assert.deepEqual(writes,['POST','PATCH','PATCH','PATCH','PATCH']);
  assert.equal(names.get(4),'team/new-echo');
});
