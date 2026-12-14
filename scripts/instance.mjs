import { appBranch } from '../apps/atlas/app-branch.mjs';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, fork, spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { startup, profileStartup } from '../apps/atlas/instance-boot.mjs';
import { assertPortFree } from '../apps/atlas/transfer-lifecycle.mjs';

const root = path.resolve(process.env.ATLAS_INSTANCES_DIR || path.join(os.homedir(), '.atlas-instances'));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', {mode:0o600});
const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
const usage = `node scripts/instance.mjs install NAME (--data OWNER/REPO --echo OWNER/REPO | --local)
    [--app OWNER/REPO_OR_PATH] [--branch NAME] [--run chronos,mnemo,...] [--port NUMBER] [--autostart | --manual]
node scripts/instance.mjs start NAME
node scripts/instance.mjs company NAME --setup PRIVATE_FILE
node scripts/instance.mjs autostart NAME [--disable]
node scripts/instance.mjs list
node scripts/instance.mjs migrate [--hub USER@HOST] [--github] [--apply]`;

function source(input, writable = false) {
  if (fs.existsSync(input)) {
    const dir = fs.realpathSync(input);
    if (writable && git('-C', dir, 'rev-parse', '--is-bare-repository') !== 'true')
      throw Error('Use a bare Git repository for data and Echo: ' + dir);
    return dir;
  }
  const repo = input.replace(/^https:\/\/github\.com\//i,'').replace(/\.git$/i,'');
  if (!/^[\w-]+\/[\w-][\w.-]*$/.test(repo)) throw Error('Expected GitHub owner/repo or existing Git path: ' + input);
  const info = JSON.parse(execFileSync('gh', ['api','--hostname','github.com','repos/'+repo], {encoding:'utf8'}));
  if (info.full_name.toLowerCase() !== repo.toLowerCase() || (writable && info.default_branch !== 'main') ||
      (writable && (info.visibility !== 'private' || !info.permissions?.push)))
    throw Error('Expected main and private, writable data and Echo repositories: ' + repo);
  return info.full_name;
}

function clone(repo, dir) {
  if (path.isAbsolute(repo)) git('clone','-q','--no-hardlinks',repo,dir);
  else execFileSync('gh',['repo','clone',repo,dir,'--','-c','core.longpaths=true'],{stdio:'inherit'});
}

function installed() {
  return fs.readdirSync(root).flatMap(name => {
    const file = path.join(root,name,'config.json');
    return fs.existsSync(file) ? [read(file)] : [];
  });
}

async function checkPorts(ports) {
  for (const [app, port] of Object.entries(ports)) {
    try { await assertPortFree(port); }
    catch { throw Error(app + ' port ' + port + ' is unavailable'); }
  }
}

async function allocate(apps, configs, requested) {
  const taken = new Set(configs.flatMap(c => Object.values(c.ports)));
  for (let base = Number(requested ?? 12000); base >= 1024 && base + apps.length <= 65535; base += 100) {
    if (!Number.isInteger(base)) break;
    const ports = Object.fromEntries(['atlas', ...apps].map((app,i) => [app,base+i]));
    try {
      if (Object.values(ports).some(p => taken.has(p))) throw Error('Port range already assigned');
      await checkPorts(ports);
      return ports;
    } catch (e) { if (requested !== undefined) throw e; }
  }
  throw Error('No usable port range');
}

async function install(name, dir, options) {
  if (!options.standby && (options.local ? options.data || options.echo : !options.data || !options.echo)) throw Error(usage);
  if (fs.existsSync(dir)) throw Error('Instance already exists: ' + name);
  const configs = installed();
  const standby = options.standby;
  const branch = appBranch(standby?.branch ?? options.branch);
  let appRepo = standby?.appRepo || source(options.app || path.resolve(import.meta.dirname,'..'));
  const repo = path.join(dir,'project-atlas');
  const dataHome = standby?.dataHome || (options.local ? path.join(dir,'data.git') : source(options.data,true));
  const echoRepo = standby?.echoRepo || (options.local ? path.join(dir,'echo.git') : source(options.echo,true));
  if (!options.app && !standby && !path.isAbsolute(dataHome)) {
    // A one-command install from a GitHub clone should keep updating even
    // if the initial checkout is moved or removed.
    const origin = git('-C',appRepo,'remote','get-url','origin');
    const remote = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w-]+\/[\w.-]+)$/.exec(origin);
    if (remote) appRepo = source(remote[1]);
  }
  const key = s => process.platform === 'win32' || !path.isAbsolute(s) ? s.toLowerCase() : s;
  const writable = [dataHome,echoRepo];
  if (new Set([appRepo,...writable].map(key)).size !== 3 || configs.some(c =>
    [c.dataHome,c.echoRepo].map(key).includes(key(appRepo)) ||
    writable.some(r => [c.appRepo,c.dataHome,c.echoRepo].map(key).includes(key(r)))))
    throw Error('Data and Echo must each have a dedicated repository');
  fs.mkdirSync(dir,{mode:0o700});
  try {
    if (standby) {
      clone(path.resolve(import.meta.dirname,'..'),repo);
      git('-C',repo,'remote','set-url','origin','https://github.com/'+appRepo+'.git');
    } else clone(appRepo,repo);
    if (standby || options.branch !== undefined || !path.isAbsolute(appRepo)) {
      const remote = 'refs/remotes/origin/'+branch;
      git('-C',repo,'show-ref','--verify',remote);
      git('-C',repo,'checkout','-q','-B',branch,remote);
    }
    // Include tracked working changes when installing from a local checkout.
    if (options.branch === undefined && path.isAbsolute(appRepo) && git('-C',appRepo,'rev-parse','--is-bare-repository') === 'false') {
      const diff = execFileSync('git',['-C',appRepo,'diff','--binary','HEAD'],{maxBuffer:64<<20});
      if (diff.length) execFileSync('git',['-C',repo,'apply','-'],{input:diff});
    }
    const apps = path.join(repo,'apps');
    if (read(path.join(apps,'atlas','atlas.json')).instanceVersion !== 1)
      throw Error('The app repository needs Atlas instance support');
    const services = fs.readdirSync(apps).filter(app => {
      const manifest = path.join(apps,app,'atlas.json');
      return app === 'hestia' || fs.existsSync(manifest) && read(manifest).local?.start;
    }).sort();
    const run = options.run === 'all' ? services : [...new Set((options.run ?? 'chronos,mnemo').split(',').map(s=>s.trim()).filter(Boolean))];
    for (const app of run) if (!services.includes(app)) throw Error('Unsupported local app: ' + app);
    const ports = await allocate([...services,'videoKit','codeKit','supervisor'], configs, options.port);
    const home = path.join(dir,'data-project-atlas');
    if (options.local) for (const remote of writable) git('init','-q','--bare','-b','main',remote);
    if (standby) {
      git('clone','-q','--branch','main','--single-branch','https://github.com/'+dataHome+'.git',home);
      git('-C',home,'push','--dry-run','--no-verify','origin','HEAD:refs/heads/atlas-standby-check-'+name);
    } else clone(dataHome,home);
    if (git('-C',home,'branch','--show-current') !== 'main') throw Error('Data needs a main branch');
    if (fs.existsSync(path.join(home,'apps/atlas/app-owners.json')))
      throw Error('Paired data homes need their existing director journal');
    if (run.includes('hestia') && !options.local && !git('-C',home,'branch','--list','main'))
      throw Error('Initialize the data repository on main before running Hestia');
    const core = path.join(home,'apps/mnemo/Core');
    if (!fs.existsSync(core)) {
      fs.mkdirSync(core,{recursive:true});
      fs.writeFileSync(path.join(core,'Workspace.md'),'# ' + name + '\n');
    }
    if (options.local) {
      git('-C',home,'add','apps/mnemo');
      git('-C',home,'-c','user.name=Atlas','-c','user.email=atlas@localhost','commit','--allow-empty','-qm','Initialize Atlas data');
      git('-C',home,'push','-q','origin','main');
    }
    const seed = read(path.join(apps,'atlas','seed','registry.json'));
    write(path.join(dir,'registry.json'), {apps:seed.apps.map(a=>({...a,repo:appRepo,installs:[]})),
      connections:seed.connections.map(({id,name,provides,check})=>({id,name,provides,check,status:'off'})),
      deviceNames:{},deviceSsh:{},places:[],repoNotes:{}});
    const config = {instance:name,appRepo,appBranch:branch,repo,dataHome,echoRepo,ports,run,brain:'mnemo'};
    const hestia = path.join(dir,'hestia');
    const mirror = path.join(home,'apps/hestia');
    if (!standby && fs.existsSync(mirror)) fs.cpSync(mirror,hestia,{recursive:true,filter:file => {
      if (fs.lstatSync(file).isSymbolicLink()) throw Error('Linked Hestia files cannot be restored');
      return !['.git','config.json','google-token.json'].includes(path.basename(file));
    }});
    git('init','-q','-b','main',hestia); // honor Hestia's .gitignore during Atlas checkpoints
    if (standby) {
      Object.assign(config,{bootstrapStandby:standby.source,handoverDevice:standby.target,
        bootstrapGitHubCli:standby.useGh});
      fs.writeFileSync(hestia+'.atlas-managed','{}',{mode:0o600});
      fs.writeFileSync(path.join(dir,'transfer.key'),standby.key,{mode:0o600,flag:'wx'});
    }
    if (run.includes('hestia') || standby) {
      config.mirror = {hestia};
      // Protect the first checkpoint before Hestia writes its full ignore rules.
      const ignore = path.join(hestia,'.gitignore');
      if (!fs.existsSync(ignore)) fs.writeFileSync(ignore,'config.json\ngoogle-token.json\n*.agekey\n/mnemo/\n/repos/\n/worktrees/\n');
    }
    if (!path.isAbsolute(appRepo)) write(path.join(hestia,'config.json'),{github:{owner:appRepo.split('/')[0]}});
    // A standalone launcher stays with the instance even if the source checkout moves.
    fs.writeFileSync(path.join(dir,'start.mjs'), `process.env.ATLAS_INSTANCES_DIR = ${JSON.stringify(root)};
process.argv = [process.execPath, import.meta.filename, 'start', ${JSON.stringify(name)}];
await import('./project-atlas/scripts/instance.mjs');
`);
    const launcher = path.join(repo,'scripts','instance.mjs');
    if (!fs.existsSync(launcher)) fs.copyFileSync(import.meta.filename,launcher);
    try { execFileSync('age-keygen',['-o',path.join(dir,'age.key')],{stdio:'ignore'}); }
    catch { console.warn('Credentials disabled until you supply ' + path.join(dir,'age.key')); }
    write(path.join(dir,'config.json'),config);
    if (!standby) show(config);
  } catch (error) {
    fs.rmSync(dir,{recursive:true,force:true});
    throw error;
  }
}

function show(c) {
  const current = c.profile ? read(path.join(c.profile,'config.json')) : c;
  console.log(c.instance, 'http://127.0.0.1:'+c.ports.atlas+'/', c.profile || path.dirname(c.repo), (current.run || []).join(','));
}

async function start(dir) {
  const c = read(path.join(dir,'config.json'));
  if (c.profile && c.instance === 'personal' && path.basename(dir)==='personal') {
    if(process.platform==='win32') await assertPortFree(c.ports.atlas);
    await profileStartup(c,'start');
    return;
  }
  if (c.instance !== path.basename(dir) || c.repo !== path.join(dir,'project-atlas') ||
      Object.values(c.ports).some(p => !Number.isInteger(p) || p < 1024 || p > 65535) ||
      new Set(Object.values(c.ports)).size !== Object.keys(c.ports).length)
    throw Error('Invalid instance paths or ports');
  const home = path.join(dir,'data-project-atlas');
  for (const flag of [[],['--push']]) {
    const url = git('-C',home,'remote','get-url',...flag,'--all','origin');
    const matches = path.isAbsolute(c.dataHome)
      ? path.isAbsolute(url) && path.relative(c.dataHome,url) === ''
      : ['https://github.com/'+c.dataHome+'.git','git@github.com:'+c.dataHome+'.git','https://github.com/'+c.dataHome].includes(url);
    if (!matches) throw Error('Data origin differs from the installed repository');
  }
  const env = {...process.env};
  for (const k of Object.keys(env))
    if (/^(ATLAS|APP_AI|CHRONOS|ATHENA|MNEMO|HERMES|HESTIA|KTESIOS|MUSIC|TALOS|AGORA|DAEDALUS|LYRA)_/i.test(k)) delete env[k];
  Object.assign(env,{ATLAS_DATA:dir,ATLAS_PRIVATE_DIR:dir,ATLAS_PORT:String(c.ports.atlas),ATLAS_INSTANCE:c.instance,
    ATLAS_CONNECTIONS_DIR:path.join(dir,'connections'),ATLAS_GMAIL_ACCESS_DIR:path.join(dir,'gmail-access'),
    ATLAS_AGE_IDENTITY:path.join(dir,'age.key'),CHRONOS_KEY_FILE:path.join(dir,'chronos.key'),
    HERMES_OUTLOOK_CREDENTIAL_DIR:path.join(dir,'outlook'),HESTIA_PRIVATE_UPLOADS:path.join(dir,'uploads'),
    APP_AI_DATA:path.join(dir,'hestia')});
  // Hold a separate socket across startup and self-restarts. Two simultaneous starts
  // must never reach Atlas's data-home initialization together.
  const {supervisor,...services} = c.ports;
  const guard = net.createServer(socket => socket.destroy());
  await new Promise((resolve,reject) => {
    guard.once('error', () => reject(Error('Instance already running or supervisor port unavailable')));
    guard.listen(supervisor,'127.0.0.1',resolve);
  });
  guard.unref();
  let child;
  const stop = () => { if (child?.connected) child.send('shutdown'); };
  process.on('SIGINT',stop);
  process.on('SIGTERM',stop);
  do {
    await checkPorts(services);
    child = fork(path.join(c.repo,'apps/atlas/server.mjs'),[],{cwd:c.repo,env,execArgv:[]});
    process.exitCode = await new Promise(resolve => child.once('exit',code => resolve(code ?? 1)));
  } while (process.exitCode === 75);
}

async function main() {
  const {positionals:[action,name,...rest],values} = parseArgs({allowPositionals:true,options:{
    setup:{type:'string'},hub:{type:'string'},apply:{type:'boolean'},github:{type:'boolean'},
    autostart:{type:'boolean'},manual:{type:'boolean'},disable:{type:'boolean'},
    app:{type:'string'},branch:{type:'string'},data:{type:'string'},echo:{type:'string'},local:{type:'boolean'},run:{type:'string'},port:{type:'string'}}});
  if (action==='migrate' && !name && Object.keys(values).every(key=>['hub','apply','github'].includes(key))) {
    const {migrate} = await import('./atlas-migration.mjs');
    return migrate(values);
  }
  if (values.hub || values.apply || values.github) throw Error(usage);
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  if (action === 'list') return installed().forEach(show);
  if (!name || !/^[a-z][a-z0-9-]{0,47}$/.test(name) || rest.length) throw Error(usage);
  const dir = path.join(root,name);
  if (action==='company' && values.setup && Object.keys(values).length===1) {
    const {setupCompany}=await import('../apps/agora/setup.mjs');
    setupCompany(dir,values.setup);
    console.log('Company settings installed. Restart this server to activate employee HTTPS.');
    return;
  }
  if(values.setup) throw Error(usage);
  if (action === 'start' && !Object.keys(values).length) return start(dir);
  if (action === 'autostart') {
    const c = read(path.join(dir,'config.json'));
    const mode = values.disable ? 'disable' : 'enable';
    const on = c.profile && name==='personal' ? await profileStartup(c,mode) : await startup(dir,mode);
    console.log(name+' automatic startup '+(on ? 'enabled' : 'disabled'));
    return;
  }
  if (action !== 'install' || values.disable || values.autostart && values.manual) throw Error(usage);
  const lock = path.join(root,'.installing');
  fs.mkdirSync(lock);
  try { await install(name,dir,values); }
  finally { fs.rmdirSync(lock); }
  if (values.autostart || (!values.manual && !values.local && !path.isAbsolute(read(path.join(dir,'config.json')).dataHome)
      && ['win32','linux'].includes(process.platform))) {
    try {
      await startup(dir,'enable',{launch:true});
      if (process.platform === 'win32') {
        const log = fs.openSync(path.join(dir,'startup.log'),'a');
        const child = spawn(process.execPath,[path.join(dir,'start.mjs')],{
          cwd:dir,windowsHide:true,detached:true,stdio:['ignore',log,log]});
        fs.closeSync(log);
        await new Promise((resolve,reject)=>child.once('spawn',resolve).once('error',reject));
        child.unref();
      }
      console.log('Automatic startup enabled.');
    } catch (error) {
      throw Error('Installed '+name+', but automatic startup failed. '+error.message+' Run npm run instance -- start '+name+' for this session.');
    }
    const url = 'http://127.0.0.1:'+read(path.join(dir,'config.json')).ports.atlas+'/';
    for (let i=0;i<120;i++) {
      const ready = await fetch(url+'api/health',{redirect:'error',signal:AbortSignal.timeout(1000)})
        .then(r=>r.json()).catch(()=>null);
      if (ready?.instance === name) return console.log('Open '+url);
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    throw Error('Installed '+name+' but could not verify startup at '+url+'. Check the startup log or systemd service.');
  }
}
// Imported by the verified Linux bootstrap, before the service starts.
export async function installStandby(spec) {
  const {name,source,target,appRepo,dataHome,echoRepo,key} = spec;
  if (!/^[a-z][a-z0-9-]{0,47}$/.test(name) || ![source,target].every(id=>/^[a-z0-9][a-z0-9-]{0,80}$/.test(id)) ||
      source === target || ![appRepo,dataHome,echoRepo].every(r=>/^[\w-]+\/[\w-][\w.-]*$/.test(r)) ||
      !/^AGE-SECRET-KEY-(?:PQ-)?1[A-Z0-9]{58}\n$/.test(key)) throw Error('Invalid standby configuration');
  const dir = path.join(root,name);
  const lock = path.join(root,'.installing');
  fs.mkdirSync(lock);
  try {
    if (!fs.existsSync(dir)) await install(name,dir,{run:'',standby:spec});
    else {
      const c = read(path.join(dir,'config.json'));
      if (c.instance !== name || c.bootstrapStandby !== source || c.handoverDevice !== target ||
          (c.appBranch ?? 'main') !== (spec.branch ?? 'main') || c.appRepo !== appRepo || c.dataHome !== dataHome || c.echoRepo !== echoRepo ||
          c.repo !== path.join(dir,'project-atlas') || fs.realpathSync(dir) !== dir ||
          fs.readFileSync(path.join(dir,'transfer.key'),'utf8') !== key)
        throw Error('Existing workspace has a different owner, repository or key');
    }
    await startup(dir,'enable',{launch:true});
  } finally { fs.rmdirSync(lock); }
}

// The standalone start.mjs launcher sets argv explicitly. The SSH bootstrap
// imports this module from node -e with no script argument.
if (process.argv[1]) main().catch(error => {console.error(error.message);process.exitCode=1;});
