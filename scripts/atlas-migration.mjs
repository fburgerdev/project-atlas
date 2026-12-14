// This module can also run from stdin over an authenticated SSH connection.
// Only migration code crosses the connection, never credentials or profiles.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';

// Resolve by immutable GitHub identity. An old slug may be reused after a move.
const repos = [
  ['0a8770c1dc45e81aaeca24bbd073a81cd99ec8a7149e50a8b2b29d2c0f627a28','fburgerdev/project-atlas','meet-project-atlas/project-atlas'],
  ['27e2e7e2075754b5ed1a210a0f99d7c0f076850594e65ecf8a956e942805b06a','fburgerdev/data-project-atlas','fburgerdev/project-atlas-data'],
  ['b040368a0cb5382b7b5050544e9a8db3c3d0fcd14c7fd4f2a6b4f89427c461b5','fburgerdev/atlas-echo','fburgerdev/project-atlas-echo'],
  ['2ccb364cf47f0634a9ef02c23edbb325a50e3b1ca3df85621bd92d99d1fc222c','TheOater/data-project-atlas','TheOater/project-atlas-data'],
  ['73232c0995602f613fb7c68be69dd157aac0a06249660da6fb2e0e3885d51a71','TheOater/atlas-echo','TheOater/project-atlas-echo'],
];
const command = (bin,args,options={}) => execFileSync(bin,args,{
  encoding:'utf8',timeout:60000,stdio:['pipe','pipe','inherit'],...options
}).trim();
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const same = (a,b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const target = i => repos[i][2];
const fingerprint = id => createHash('sha256').update(String(id)).digest('hex');

export function githubMigration(apply, api = args => JSON.parse(command('gh',['api','--hostname','github.com',...args])),
    mappings=repos, verifyOnly=false) {
  function check([id,from,to],final=false) {
    let info;
    try { info = api(['repos/'+(final ? to : from)]); }
    catch (error) {
      if(final) throw error;
      info = api(['repos/'+to]);
    }
    if (fingerprint(info.id) !== id || (!same(info.full_name,to) && (final || !same(info.full_name,from))) ||
        info.default_branch !== 'main' || (id !== mappings[0][0] && !info.private))
      throw Error('Unexpected repository identity, privacy or branch for '+to);
    if (!same(info.full_name,to) && !info.permissions?.admin) throw Error('GitHub admin access required for '+from);
    return !same(info.full_name,to);
  }
  if(verifyOnly) return mappings.forEach(row=>check(row,true));
  const pending = mappings.filter(row=>check(row));
  if(pending.some(([id])=>id===mappings[0][0]) && api(['orgs/meet-project-atlas']).id!==367843514)
    throw Error('Unexpected GitHub transfer destination');
  for (const [id,from,to] of pending) {
    console.log(from+' -> '+to);
    if (!apply) continue;
    const [owner,name]=to.split('/');
    const route='repos/'+from;
    if (id===mappings[0][0]) api(['-X','POST',route+'/transfer','-f','new_owner='+owner]);
    else api(['-X','PATCH',route,'-f','name='+name]);
    check([id,from,to],true);
  }
}

function rewrite(value,i) {
  const [,from,to]=repos[i];
  const m=/^(https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)?([\w-]+\/[\w-]+)(\.git)?\/?$/i.exec(value);
  if (!m || !(same(m[2],from)||same(m[2],to))) throw Error('Unexpected repository. Expected '+from+' or '+to);
  return (m[1]||'')+to+(m[3]||'');
}

function service() {
  if(process.platform==='linux') for(const unit of ['atlas.service','app-atlas.service']) {
    let pid;
    try { pid=command('systemctl',['--user','show',unit,'-p','MainPID','--value'],{stdio:'pipe'}); } catch { continue; }
    if(!/^[1-9]\d*$/.test(pid)) continue;
    const base='/proc/'+pid;
    const env=fs.readFileSync(base+'/environ','utf8').split('\0');
    const get=k=>env.find(s=>s.startsWith(k+'='))?.slice(k.length+1);
    const cwd=fs.realpathSync(base+'/cwd');
    return {unit,cwd,dir:get('ATLAS_DATA'),port:get('ATLAS_PORT'),repo:get('ATLAS_PROJECT_REPO'),home:get('ATLAS_DATA_HOME')};
  }
  return {};
}

export function planDevice({home=os.homedir(),env=process.env,svc=service(),checkout=process.cwd()}={}) {
  const root=path.resolve(env.ATLAS_INSTANCES_DIR || path.join(home,'.atlas-instances'));
  const dir=path.resolve(svc.cwd || checkout,svc.dir || env.ATLAS_DATA ||
    path.join(env.LOCALAPPDATA || path.join(home,'.local','share'),'atlas'));
  const changes=[], seen=new Map();
  function config(file,next) {
    const before=fs.existsSync(file) ? fs.readFileSync(file,'utf8') : null;
    if(before && JSON.stringify(JSON.parse(before))===JSON.stringify(next)) return;
    changes.push({label:file,apply(){
      if((fs.existsSync(file)?fs.readFileSync(file,'utf8'):null)!==before) throw Error('Configuration changed: '+file);
      fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
      const tmp=file+'.'+randomUUID();
      fs.writeFileSync(tmp,JSON.stringify(next,null,2)+'\n',{mode:0o600,flag:'wx',flush:true});
      if(before) fs.copyFileSync(file,tmp+'.bak',fs.constants.COPYFILE_EXCL);
      fs.renameSync(tmp,file);
    }});
  }
  function remote(folder,i,optional=false) {
    if(optional && !fs.existsSync(folder)) return;
    const real=fs.realpathSync(folder);
    if(seen.has(real)) {
      if(seen.get(real)!==i) throw Error('Conflicting repository roles at '+real);
      return;
    }
    seen.set(real,i);
    const git=(...args)=>command('git',['-C',real,...args],{stdio:'pipe'});
    const bare=git('rev-parse','--is-bare-repository')==='true';
    if(fs.realpathSync(git('rev-parse',bare?'--absolute-git-dir':'--show-toplevel'))!==real)
      throw Error('Unexpected checkout root '+real);
    for(const key of ['url','pushurl']) {
      const field='remote.origin.'+key;
      if(key==='pushurl' && !git('config','--local','--name-only','--list').split(/\r?\n/).includes(field)) continue;
      const old=git('config','--local','--get-all',field);
      const next=rewrite(old,i);
      if(old!==next) changes.push({label:real+' '+key+' -> '+target(i),apply(){
        if(git('config','--local','--get-all',field)!==old) throw Error('Remote changed at '+real);
        git('config','--local',field,next);
      }});
    }
  }
  function profile(folder,c,data,echo) {
    if(c.appRepo && path.isAbsolute(c.appRepo)) remote(c.appRepo,0);
    else if(c.appRepo) rewrite(c.appRepo,0);
    if(c.dataHome) rewrite(c.dataHome,data);
    if(c.echoRepo) rewrite(c.echoRepo,echo);
    const journal=path.join(folder,'director.json');
    if(fs.existsSync(journal) && !['stable','uninitialized'].includes(read(journal).phase))
      throw Error('Finish the Director transfer before migrating '+folder);
    if(c.handoverRepo) {
      const slug=c.handoverRepo.replace(/^https:\/\/github\.com\//i,'').replace(/\.git$/i,'');
      if([repos[data][1],repos[data][2]].some(name=>same(name,slug))) c={...c,handoverRepo:target(data)};
    }
    remote(c.repo,0);
    remote(path.join(folder,'data-project-atlas'),data,true);
    remote(path.join(folder,'echo-published.git'),echo,true);
    const profiles = new Set([c.mirror?.hestia,path.join(folder,'hestia'),path.join(folder,'apps','hestia')]);
    if(data===1) profiles.add(path.join(env.LOCALAPPDATA || path.join(home,'.local','share'),'app-ai'));
    for(const profile of profiles) {
      if(!profile || !path.isAbsolute(profile)) continue;
      for(const [rel,index] of [['mnemo',data],['repos/fburgerdev/project-atlas',0],['repos/meet-project-atlas/project-atlas',0]]) {
        const clone=path.join(profile,rel);
        if(fs.existsSync(path.join(clone,'.git'))) remote(clone,index);
      }
    }
    return {...c,appRepo:target(0),...(c.dataHome && {dataHome:target(data)}),echoRepo:target(echo)};
  }
  const file=path.join(dir,'config.json');
  if(!fs.existsSync(file)) throw Error('No existing personal profile at '+dir+'. Set ATLAS_DATA to its actual folder.');
  const c=read(file);
  if(c.instance || (c.workspaceName && c.workspaceName!=='personal')) throw Error('Expected the original personal profile');
  const repo=path.resolve(svc.cwd || checkout,svc.repo || c.repo ||
    (svc.cwd ? command('git',['-C',svc.cwd,'rev-parse','--show-toplevel']) : checkout));
  if(!svc.cwd && checkout!==repo && fs.existsSync(path.join(checkout,'apps','atlas','server.mjs'))) remote(checkout,0);
  const port=Number(svc.port || env.ATLAS_PORT || 4700);
  if(!Number.isInteger(port)||port<1||port>65535) throw Error('Invalid personal dashboard port');
  if(svc.home) rewrite(svc.home,1);
  const personal=profile(dir,{...c,repo,workspaceName:'personal',...(svc.unit && {workspaceUnit:svc.unit})},1,2);
  config(file,personal);
  const entry=path.join(root,'personal','config.json');
  if(fs.existsSync(entry) && read(entry).profile!==dir) throw Error('Another personal installation already exists');
  config(entry,{instance:'personal',profile:dir,repo,appRepo:target(0),dataHome:target(1),echoRepo:target(2),
    ports:{atlas:port},run:c.run||[],unit:svc.unit || c.workspaceUnit || c.director?.serviceUnit || 'atlas.service'});
  const oater=path.join(root,'oater','config.json');
  if(fs.existsSync(oater)) {
    const named=read(oater);
    if(named.instance!=='oater' || !named.dataHome || !named.echoRepo) throw Error('Invalid Oater profile');
    config(oater,profile(path.dirname(oater),named,3,4));
  } else console.log('No Oater installation here. No new publisher created.');
  return changes;
}

export function device(apply) {
  const changes=planDevice();
  console.log(os.hostname(),changes.length+' changes');
  for(const change of changes) {
    console.log(change.label);
    if(apply) change.apply();
  }
  if(apply && planDevice().length) throw Error('Local migration verification failed');
}

export function migrate({hub,apply=false,github=false}) {
  function peer(write) {
    if(!hub) return;
    if(!/^[\w][\w.-]*(?:@[\w][\w.-]*)?$/.test(hub)) throw Error('Expected an SSH alias or user@host');
    const input=fs.readFileSync(import.meta.filename,'utf8')+'\ndevice('+write+');\n';
    console.log(command('ssh',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',hub,'node --input-type=module -'],{input}));
  }
  device(false);
  peer(false);
  if(github) githubMigration(apply);
  if(!apply) return console.log('Preview only. Use --apply to make these changes.');
  if(!github) githubMigration(false,undefined,repos,true);
  peer(true);
  device(true);
  console.log('Verified. Restart Atlas on each device to reload the new configuration.');
}
