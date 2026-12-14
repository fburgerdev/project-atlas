import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {instanceTarget} from '../instance-peer.mjs';
import {startup,unitText} from '../instance-boot.mjs';

test('startup and SSH target are scoped to one workspace and one device',async t=>{
  assert.equal(instanceTarget('hub','flo'),'flo@hub');
  assert.equal(instanceTarget('hub',''),'hub');
  for (const user of ['me@other','-o','foo bar','x\ny']) assert.throws(()=>instanceTarget('hub',user));
  const unit = unitText('/home/a b/.atlas-instances/team');
  assert.match(unit,/KillMode=mixed/);
  assert.match(unit,/Restart=on-failure/);
  assert.match(unit,/\/team\/start.mjs"/);
  if (process.platform !== 'linux') return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'atlas-boot-'));
  const prev = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = root;
  t.after(()=>{
    if (prev === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME=prev;
    fs.rmSync(root,{recursive:true,force:true});
  });
  const dir = path.join(root,'team');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'start.mjs'),'');
  const opts = {execute:async()=>({stdout:'no'})};
  await assert.rejects(startup(dir,'enable',opts),/enable-linger/);
  fs.mkdirSync(path.join(root,'systemd/user'),{recursive:true});
  const file=path.join(root,'systemd/user/atlas-instance-team.service');
  fs.writeFileSync(file,'unmanaged');
  await assert.rejects(startup(dir,'enable',opts),/Another service/);
  assert.equal(fs.readFileSync(file,'utf8'),'unmanaged');
});

test('Devices installs and repairs a separate booting Linux standby, moves Athena and returns it',
  {timeout:120000,skip:process.platform!=='linux'},async t=>{
  try { execFileSync('age',['--version']); execFileSync('age-keygen',['--version']); }
  catch { return t.skip('age is unavailable'); }
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'atlas-hub-'));
  const repo = path.resolve(import.meta.dirname,'../../..');
  const dir = id=>path.join(root,id,'.atlas-instances','team');
  const read = file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const config = id=>read(path.join(dir(id),'config.json'));
  const bin=path.join(root,'bin');
  fs.mkdirSync(bin);
  for (const id of ['laptop','hub']) {
    fs.mkdirSync(path.dirname(dir(id)),{recursive:true});
    fs.writeFileSync(path.join(root,id,'serve'),JSON.stringify({TCP:{443:{HTTPS:true}},Web:{}}));
  }
  // Reserve the default ranges also used by the parallel local instance fixture.
  const personal = path.join(root,'hub','.atlas-instances','personal');
  fs.mkdirSync(personal);
  fs.writeFileSync(path.join(personal,'config.json'),JSON.stringify({ports:{atlas:12000,athena:12100,mnemo:12200,chronos:12300},dataHome:'a/b',echoRepo:'a/c',appRepo:'a/d'}));
  const log = path.join(root,'log');
  t.after(async()=>{
    for (const id of ['laptop','hub']) {
      const file = path.join(root,id,'pid');
      if (!fs.existsSync(file)) continue;
      const pid=Number(fs.readFileSync(file,'utf8'));
      if (pid>1) try { process.kill(pid,'SIGTERM'); } catch {}
    }
    await delay(1200);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5});
  });
  const script = (name,body)=>fs.writeFileSync(path.join(bin,name),'#!/bin/sh\nset -eu\n'+body+'\n',{mode:0o700});
  const git=(...args)=>execFileSync('git',args,{stdio:'pipe',encoding:'utf8'}).trim();
  const code = path.join(root,'code');
  git('clone','-q','--no-hardlinks',repo,code);
  git('-C',code,'branch','-M','main');
  const diff = execFileSync('git',['-C',repo,'diff','--binary','HEAD','apps/atlas','scripts/instance.mjs'],{maxBuffer:8<<20});
  if (diff.length) execFileSync('git',['-C',code,'apply','-'],{input:diff});
  git('-C',code,'add','.');
  git('-C',code,'-c','user.name=Test','-c','user.email=test@example.test','commit','--allow-empty','-qm','fixture');
  const data = path.join(root,'seed');
  git('init','-q','-b','main',data);
  git('-C',data,'-c','user.name=Test','-c','user.email=test@example.test','commit','--allow-empty','-qm','data');
  git('clone','-q','--bare',data,path.join(root,'data'));
  git('init','-q','-b','main','--bare',path.join(root,'echo'));
  const cfg = path.join(root,'gitconfig');
  for (const name of ['code','data','echo'])
    git('config','--file',cfg,'url.'+path.join(root,name)+'.insteadOf','https://github.com/company/'+name+'.git');
  const realGit=execFileSync('which',['git'],{encoding:'utf8'}).trim();
  script('git',`
if [ "$1" = -C ] && [ "$3" = remote ] && [ "$4" = get-url ]; then
  exec "${realGit}" -C "$2" config --get remote.origin.url
fi
exec "${realGit}" "$@"`);
  script('gh',`case "$1" in
api) printf '{"full_name":"%s","default_branch":"main","visibility":"private","permissions":{"push":true}}' "\${4#repos/}";;
repo) exec git clone -q --branch main "https://github.com/$3.git" "$4";;
*) exit 1;;
esac`);
  script('ssh',`test "$8" = flo@hub
test "$5" = StrictHostKeyChecking=yes
export HOME="$FIX/hub" SELF=hub OTHER=laptop
unset ATLAS_DATA ATLAS_INSTANCE ATLAS_INSTANCES_DIR ATLAS_PROJECT_REPO
cd "$HOME"
exec /bin/sh -c "$9"`);
  script('loginctl','echo yes');
  script('systemctl',`
case "$2" in
enable)
  touch "$HOME/enabled"
  if [ "$3" = --now ] && [ ! -e "$HOME/pid" ]; then
    node "$HOME/.atlas-instances/team/start.mjs" >>"$FIX/log" 2>&1 </dev/null &
    echo $! >"$HOME/pid"
  fi;;
disable) rm -f "$HOME/enabled";;
is-enabled) test -f "$HOME/enabled" && echo enabled;;
is-active) echo active;;
esac`);
  script('tailscale',`exec node "$FIX/ts.cjs" "$@"`);
  fs.writeFileSync(path.join(root,'ts.cjs'),`
const {SELF,OTHER,HOME}=process.env,fs=require('fs');
const peer=id=>({ID:'id-'+id,HostName:id,DNSName:id+'.test.ts.net.',Online:true,OS:'linux',UserID:1});
const file=HOME+'/serve';
if (process.argv[2]==='status') console.log(JSON.stringify({Self:peer(SELF),Peer:{other:peer(OTHER)},BackendState:'Running',User:{1:{LoginName:'demo@example.test'}}}));
else if(process.argv[3]==='status') console.log(fs.readFileSync(file,'utf8'));
else {
  const status=JSON.parse(fs.readFileSync(file)),port=process.argv[4].split('=')[1];
  if(status.TCP[port])process.exit(1);
  status.TCP[port]={HTTPS:true};
  status.Web[SELF+'.test.ts.net:'+port]={Handlers:{'/':{Proxy:process.argv[5]}}};
  fs.writeFileSync(file,JSON.stringify(status));
}`);
  const preload=path.join(root,'transport.mjs');
  fs.writeFileSync(preload,`
import fs from 'node:fs';
const real=fetch;
globalThis.fetch=(input,init)=>{
  const url=new URL(input),{FIX,OTHER}=process.env;
  if(url.hostname===OTHER+'.test.ts.net'){
    const routes=JSON.parse(fs.readFileSync(FIX+'/'+OTHER+'/serve'));
    const target=routes.Web[url.hostname+':'+(url.port||443)].Handlers['/'].Proxy;
    return real(new URL(url.pathname+url.search,target),{...init,headers:{...init?.headers,'tailscale-user-login':'demo@example.test'}});
  }
  if(!['127.0.0.1','localhost'].includes(url.hostname))throw Error('External call');
  return real(input,init);
};`);
  const env = {PATH:bin+':'+process.env.PATH,FIX:root,SELF:'laptop',OTHER:'hub',HOME:path.join(root,'laptop'),
    GIT_CONFIG_GLOBAL:cfg,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',NODE_OPTIONS:'--import='+preload};
  const output=execFileSync(process.execPath,[path.join(code,'scripts/instance.mjs'),'install','team','--app','company/code',
    '--data','company/data','--echo','company/echo','--run','athena','--port','24700'],{env,stdio:'pipe',encoding:'utf8',timeout:30000});
  const origin='http://127.0.0.1:'+config('laptop').ports.atlas;
  assert.ok(output.includes('Open '+origin));
  assert.equal(fs.existsSync(path.join(root,'laptop/enabled')),true);
  const post=async(route,body,headers={})=>fetch(origin+'/api/'+route,{method:'POST',
    headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const success=async reply=>{
    const body=await reply.json();
    assert.equal(reply.status,200,JSON.stringify(body).slice(0,320)+' '+fs.readFileSync(log,'utf8').slice(-650));
    return body;
  };
  for(let i=0;i<100;i++){
    const state=await fetch(origin+'/api/handovers').then(r=>r.json()).catch(()=>null);
    if(state?.eligible.includes('athena')) break;
    await delay(100);
  }
  const setup={target:'hub',user:'flo',instance:'team',nodeId:'id-hub'};
  const route='handovers/setup';
  assert.equal((await post(route,setup,{'x-forwarded-host':'example'})).status,403);
  assert.equal((await post(route,{...setup,nodeId:'wrong'})).status,409);
  assert.equal(fs.existsSync(dir('hub')),false);
  assert.equal((await success(await post('instance/startup',{enabled:false}))).enabled,false);
  assert.equal((await success(await post('instance/startup',{enabled:true}))).enabled,true);
  await success(await post(route,setup));
  const hub=config('hub');
  assert.deepEqual(hub.run,[]);
  assert.equal(hub.bootstrapStandby,'laptop');
  assert.notEqual(hub.ports.atlas,12000);
  assert.equal(read(path.join(personal,'config.json')).ports.atlas,12000);
  assert.equal(fs.existsSync(path.join(root,'hub/enabled')),true);
  assert.equal(fs.existsSync(path.join(root,'hub/.config/systemd/user/atlas-instance-team.service')),true);
  assert.notEqual(fs.readFileSync(path.join(dir('hub'),'age.key'),'utf8'),fs.readFileSync(path.join(dir('laptop'),'age.key'),'utf8'));
  const pid=fs.readFileSync(path.join(root,'hub/pid'),'utf8');
  assert.equal((await post(route,{...setup,user:'another'})).status,409);
  await success(await post(route,setup));
  assert.equal(fs.readFileSync(path.join(root,'hub/pid'),'utf8'),pid);
  const state=await success(await fetch(origin+'/api/state?refresh=1'));
  assert.ok(state.live.handovers.apps.athena.peers.includes('hub'));
  const move=await success(await post('handovers/move',{app:'athena',target:'hub'}));
  assert.equal(move.phase,'away');
  assert.equal((await fetch('http://127.0.0.1:'+config('laptop').ports.athena+'/')).status,200);
  // A new Hub process takes over from the saved service, with the laptop
  // still answering on the same local bookmark.
  const hubOrigin='http://127.0.0.1:'+hub.ports.atlas;
  process.kill(Number(pid),'SIGTERM');
  for(let i=0;i<100;i++){
    if(!await fetch(hubOrigin+'/api/handovers').catch(()=>null)) break;
    await delay(100);
  }
  fs.unlinkSync(path.join(root,'hub/pid'));
  execFileSync(path.join(bin,'systemctl'),['--user','enable','--now','atlas-instance-team.service'],
    {env:{...env,HOME:path.join(root,'hub'),OTHER:'laptop',SELF:'hub'},stdio:'ignore'});
  let resumed;
  for(let i=0;i<150;i++){
    resumed=await fetch(hubOrigin+'/api/handovers').then(r=>r.json()).catch(()=>null);
    if(resumed?.eligible.includes('athena')) break;
    await delay(100);
  }
  assert.ok(resumed?.eligible.includes('athena'),fs.readFileSync(log,'utf8').slice(-650));
  assert.equal((await fetch('http://127.0.0.1:'+config('laptop').ports.athena+'/')).status,200);
  await success(await post('handovers/move',{app:'athena',bringBack:move.id}));
  assert.equal((await success(await fetch(origin+'/api/handovers'))).owners.athena,'laptop');
});
