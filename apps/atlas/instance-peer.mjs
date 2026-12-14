import { appBranch } from './app-branch.mjs';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createInterface} from 'node:readline';
import fs from 'node:fs/promises';
import path from 'node:path';

const exec = promisify(execFile);

// This function runs in the selected Linux account, before Atlas exists.
// Only fixed code is in the SSH command. Both messages travel over stdin.
async function bootstrap() {
  const fs = require('node:fs');
  const path = require('node:path');
  const {execFileSync} = require('node:child_process');
  const input = require('node:readline').createInterface({input:process.stdin});
  const lines = input[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  let step = 'Check Node 22.13 or later, Git, npm, age and systemd on this Linux device.';
  let temp;
  try {
    const [major,minor] = process.versions.node.split('.').map(Number);
    if (process.platform !== 'linux' || major < 22 || major === 22 && minor < 13) throw Error();
    const spec = await read();
    const run = (bin,...args) => execFileSync(bin,args,{encoding:'utf8',stdio:'pipe',timeout:120000}).trim();
    for (const bin of ['git','npm','age','age-keygen']) {
      step = 'The Hub needs '+bin+' on the SSH account’s PATH.';
      run(bin,'--version');
    }
    step = 'The SSH account needs a systemd user session on the Hub.';
    run('systemctl','--user','show','--property=Version');
    step = 'SSH reached a different Tailscale device or network. Check the device name.';
    const ts = JSON.parse(run('tailscale','status','--json'));
    const matches = (entry,id,dns) => entry?.ID === id && entry.DNSName?.replace(/\.$/,'') === dns;
    if (ts.BackendState !== 'Running' || !matches(ts.Self,spec.targetId,spec.dns) ||
        !Object.values(ts.Peer || {}).some(p=>matches(p,spec.sourceId,spec.sourceDns))) throw Error();
    const root = process.env.ATLAS_INSTANCES_DIR = path.join(require('node:os').homedir(),'.atlas-instances');
    fs.mkdirSync(root,{recursive:true,mode:0o700});
    if (fs.realpathSync(root) !== root) throw Error();
    process.env.GIT_TERMINAL_PROMPT = '0';
    try {
      run('gh','auth','status','--hostname','github.com');
      spec.useGh = true;
      Object.assign(process.env,{GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'credential.https://github.com.helper',
        GIT_CONFIG_VALUE_0:'!gh auth git-credential'});
    } catch { spec.useGh = false; }
    temp = fs.mkdtempSync(path.join(root,'.prepare-'));
    step = 'The Hub account needs GitHub access to the app repository.';
    run('git','clone','-q','--branch',spec.branch,'--single-branch','https://github.com/'+spec.appRepo+'.git',temp);
    step = 'Atlas versions differ. Update the laptop to the configured branch and retry.';
    if (run('git','-C',temp,'rev-parse','HEAD') !== spec.revision) throw Error();
    step = 'The Hub account needs GitHub access to the data repository on main.';
    run('git','ls-remote','--exit-code','https://github.com/'+spec.dataHome+'.git','refs/heads/main');
    step = 'The app revision does not support named Linux workspaces. Update Atlas and retry.';
    const {installStandby} = await import(require('node:url').pathToFileURL(path.join(temp,'scripts/instance.mjs')));
    if (!installStandby) throw Error();
    console.log(JSON.stringify({ready:ts.Self.ID}));
    spec.key = (await read()).key;
    step = 'Could not install this standby. Check Git push access to the data repo, the instance folder and systemd user services.';
    await installStandby(spec);
    console.log(JSON.stringify({installed:true}));
  } catch (error) {
    if (/^(Existing workspace|Another service|Linux needs|Could not verify Linux|Data and Echo)/.test(error.message)) step = error.message;
    console.log(JSON.stringify({error:step}));
  } finally {
    input.close();
    if (temp) fs.rmSync(temp,{recursive:true,force:true});
  }
}

export function instanceTarget(device,user) {
  if (typeof user !== 'string' || user && !/^[a-z_][a-z0-9_-]{0,31}$/i.test(user) ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(device)) throw Error('Enter only the SSH account name');
  return (user ? user+'@' : '')+device;
}

export async function provisionInstance({local,remote,user,config,data,crypt,beforeGrant,connect=spawn}) {
  const host = instanceTarget(remote.id,user);
  if (!local?.nodeId || !remote.nodeId || remote.nodeId === local.nodeId ||
      ![local,remote].every(d=>d.online && d.dns?.startsWith(d.id+'.') && /^[a-z0-9.-]+\.ts\.net$/i.test(d.dns)) ||
      remote.self || remote.os?.toLowerCase() !== 'linux')
    throw Error('Choose an online Linux device with a Tailscale DNS name');
  const {instance:name,dataHome,echoRepo,repo} = config;
  let appRepo = config.appRepo;
  if (path.isAbsolute(appRepo)) {
    const {stdout} = await exec('git',['-C',appRepo,'remote','get-url','origin'],{windowsHide:true});
    appRepo = stdout.trim().replace(/^(https:\/\/github.com\/|git@github.com:)/,'').replace(/\.git$/,'');
  }
  if (![appRepo,dataHome,echoRepo].every(r=>/^[\w-]+\/[\w-][\w.-]*$/.test(r)))
    throw Error('Pairing requires GitHub app, data and Echo repositories');
  const revision = (await exec('git',['-C',repo,'rev-parse','HEAD'],{windowsHide:true})).stdout.trim();
  const spec = {name,branch:appBranch(config.appBranch),appRepo,dataHome,echoRepo,revision,source:local.id,sourceId:local.nodeId,
    sourceDns:local.dns,target:remote.id,targetId:remote.nodeId,dns:remote.dns};
  const keyFile = path.join(data,'transfer.key');
  if (!await fs.stat(keyFile).catch(()=>null)) {
    const {stdout} = await exec('age-keygen',[],{windowsHide:true,timeout:10000}).catch(()=>{
      throw Error('Install age and age-keygen on this laptop to enable encrypted handovers');
    });
    const key = stdout.split(/\r?\n/).find(line=>/^AGE-SECRET-KEY-(?:PQ-)?1[A-Z0-9]{58}$/.test(line));
    if (!key) throw Error('Could not generate the workspace transfer key');
    await fs.writeFile(keyFile,key+'\n',{flag:'wx',mode:0o600,flush:true});
  }
  const key = await fs.readFile(keyFile,'utf8');
  if (!/^AGE-SECRET-KEY-(?:PQ-)?1[A-Z0-9]{58}\n$/.test(key) || !(await crypt.init()).available)
    throw Error('Check age and the workspace transfer key on this laptop');
  const command = "node -e '" + ('('+bootstrap.toString()+')()').replaceAll("'","'\\''") + "'";
  const child = connect('ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=10',host,command],
    {windowsHide:true,timeout:300000,stdio:['pipe','pipe','ignore']});
  const problem = 'Cannot reach '+host+' with trusted, non-interactive SSH and Node. Check the account, host key and Node installation.';
  const done = new Promise(resolve=>{
    child.once('error',()=>resolve(false));
    child.once('close',code=>resolve(code===0));
  });
  child.stdin.on('error',()=>{});
  const lines = createInterface({input:child.stdout});
  child.stdin.write(JSON.stringify(spec)+'\n');
  let ready = false, installed = false;
  try {
    for await (const line of lines) {
      let reply;
      try { reply = JSON.parse(line); } catch { throw Error(problem); }
      if (reply.error) throw Error(reply.error);
      if (!ready && reply.ready === remote.nodeId) {
        beforeGrant();
        ready = true;
        child.stdin.end(JSON.stringify({key})+'\n');
      } else if (ready && reply.installed) installed = true;
      else throw Error(problem);
    }
    if (!await done || !installed) throw Error(problem);
    return {host,claim:{name,branch:spec.branch,dataHome,echoRepo,appRepo,recipient:crypt.state.recipient}};
  } finally {
    lines.close();
    if (child.exitCode === null) child.kill();
  }
}
