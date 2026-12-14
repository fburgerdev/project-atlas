import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const execute = promisify(execFile);
const codeRepos = ['fburgerdev/project-atlas','meet-project-atlas/project-atlas'];
export function repositoryName(value) {
  const match = /^(?:(?:https:\/\/github\.com\/|git@github\.com:))?(meet-project-atlas\/project-atlas|fburgerdev\/[a-zA-Z0-9][a-zA-Z0-9_-]*)(?:\.git)?$/.exec(value || '');
  if (!match) throw new Error('Bootstrap needs a named Project Atlas GitHub repository');
  return match[1];
}
const httpsRepo = name => 'https://github.com/'+name+'.git';

// Supply the service account's existing gh login only for GitHub HTTPS. The
// helper reads it locally. Neither a token nor a global Git setting is written.
export function githubCredentialEnvironment(env) {
  const index = Number(env.GIT_CONFIG_COUNT || 0);
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('Invalid service Git environment');
  return {GIT_CONFIG_COUNT:String(index+1),['GIT_CONFIG_KEY_'+index]:'credential.https://github.com.helper',
    ['GIT_CONFIG_VALUE_'+index]:'!gh auth git-credential'};
}
function serviceGit() {
  const env = {...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'Never'};
  for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE','GIT_SHALLOW_FILE']) delete env[key];
  let usesGh = false;
  async function git(cwd,args,error) {
    const options = {cwd,env,windowsHide:true,timeout:120000};
    const run = () => execute('git',['-c','credential.interactive=false',...args],options).then(r => r.stdout.trim());
    try { return await run(); }
    catch {
      if (!usesGh && ['clone','fetch','ls-remote','push'].includes(args[0]) &&
          await execute('gh',['auth','status','--hostname','github.com'],{...options,timeout:10000}).then(() => true,() => false)) {
        Object.assign(env,githubCredentialEnvironment(env));
        usesGh = true;
        try { return await run(); } catch {}
      }
      if (['clone','fetch','ls-remote','push'].includes(args[0]))
        throw new Error(error + '. Check repository access for the Hub service account. If it needs GitHub sign-in, run gh auth login --hostname github.com as that account, then retry setup.');
      throw new Error(error);
    }
  }
  return {git,usesGh:() => usesGh};
}
async function exists(file) {
  try { await fs.lstat(file); return true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}
async function verifyCheckout(git,dir,remote) {
  const top = await git(dir,['rev-parse','--show-toplevel'],'Not a Git checkout: '+dir);
  if (path.resolve(top) !== await fs.realpath(dir) ||
      repositoryName(await git(dir,['config','--get','remote.origin.url'],'Missing checkout origin')) !== remote)
    throw new Error('Unexpected checkout root or origin in '+dir);
  const pushUrls = await git(dir,['config','--get-all','remote.origin.pushurl'],'No separate push URL').catch(() => '');
  if (pushUrls && pushUrls.split(/\r?\n/).some(url => repositoryName(url) !== remote))
    throw new Error('Checkout has a different push repository');
  if (codeRepos.includes(remote)) {
    const entries = ['apps/atlas/server.mjs','apps/atlas/runner.mjs'];
    await git(dir,['ls-files','--error-unmatch','--',...entries],'Checkout lacks the Atlas runner');
    for (const entry of entries) {
      if (path.relative(path.join(dir,entry),await fs.realpath(path.join(dir,entry))))
        throw new Error('Linked app entry in the project checkout');
    }
  }
}
async function checkoutAt(git,dir,remote) {
  if (!await exists(dir)) {
    const temporary = await fs.mkdtemp(path.join(path.dirname(dir),'.atlas-clone-'));
    try {
      await git(temporary,['clone','--branch','main','--single-branch','--',httpsRepo(remote),'.'],
        'The Atlas service account cannot clone '+remote);
      await verifyCheckout(git,temporary,remote);
      await fs.rename(temporary,dir);
    } finally { await fs.rm(temporary,{recursive:true,force:true}); }
  }
  if (path.relative(dir,await fs.realpath(dir))) throw new Error('Refusing linked peer checkout '+dir);
  await verifyCheckout(git,dir,remote);
  return dir;
}

// Runs inside the receiving Hub, in its actual service environment. Only
// the local checkout and local config change. Remote authorization checks
// use dry runs, and the original source retains data-home write authority.
export async function provisionPeerRuntime({data,root,repo,configuredHome,homeDir,config,source,device,contract,serviceUnit}) {
  const dataName = repositoryName(contract.home);
  const transferName = repositoryName(contract.transfer);
  const codeRepo = codeRepos[dataName === 'fburgerdev/project-atlas-data' ? 1 : 0];
  const {git,usesGh} = serviceGit();
  if (!['fburgerdev/data-project-atlas','fburgerdev/project-atlas-data'].includes(dataName) || codeRepos.includes(transferName))
    throw new Error('Unexpected data-home or transfer repository');
  if (contract.transfer.startsWith('git@')) throw new Error('The transfer adapter requires a named GitHub repository or an HTTPS remote');
  if (configuredHome && repositoryName(configuredHome) !== dataName ||
      config.handoverRepo && repositoryName(config.handoverRepo) !== transferName)
    throw new Error('Existing data repository differs from the source');
  if (config.bootstrapStandby && config.bootstrapStandby !== source ||
      config.handoverDevice && config.handoverDevice !== device ||
      config.director?.device && config.director.device !== device)
    throw new Error('Existing device identity or standby association disagrees');
  const hadDirector = await exists(path.join(data,'director-paired'));
  const hasJournal = await exists(path.join(data,'director.json'));
  if (hadDirector && !hasJournal)
    throw new Error('Restore the original paired Director journal before bootstrap');
  const unverifiedGroup = (config.director || hadDirector) && !contract.group;
  const priorAuthority = config.director?.initialDirector === device || (!config.director && hasJournal);
  if (!configuredHome && (unverifiedGroup || priorAuthority))
    throw new Error('Existing Director authority must be restored before configuring this data home');
  if (process.env.ATLAS_DATA_HOME === '') throw new Error('The Atlas service explicitly disables its data home');
  if (contract.group) {
    const members = contract.group;
    if (!Array.isArray(members) || members[0] !== source || !members.includes(device) || source === device ||
        members.some(id => typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,80}$/.test(id)) ||
        new Set(members).size !== members.length) throw new Error('Invalid existing Director group');
    if (config.director && (config.director.initialDirector !== source ||
      JSON.stringify([device,...config.director.peers].sort()) !== JSON.stringify([...members].sort())))
      throw new Error('Existing Director group disagrees with source');
    if (!config.director && hadDirector)
      throw new Error('Restore the original paired Director journal before bootstrap');
  }
  let checkout = repo;
  if (!checkout) {
    const candidate = path.resolve(root,'../..');
    const origin = await git(candidate,['config','--get','remote.origin.url'],'No monorepo origin').catch(() => '');
    if (origin && /(?:github\.com[/:])(?:fburgerdev|meet-project-atlas)\/project-atlas(?:\.git)?$/.test(origin))
      checkout = candidate;
    else checkout = await checkoutAt(git,path.join(data,'project-atlas'),codeRepo);
  }
  checkout = await fs.realpath(checkout);
  await verifyCheckout(git,checkout,codeRepo);
  const main = await git(checkout,['ls-remote','--exit-code','origin','refs/heads/main'],
    'The Atlas service account needs read access to '+codeRepo);
  const ref = main.split(/\s/)[0];
  if (!/^[a-f0-9]{40,64}$/.test(ref)) throw new Error('Invalid project repository main revision');
  await git(checkout,['fetch','--no-tags','--no-write-fetch-head','origin',ref],'Cannot verify the project checkout ancestry');
  await git(checkout,['merge-base','--is-ancestor','HEAD',ref],'The running checkout is not on the project main history');
  await git(checkout,['diff','--quiet','HEAD','--','apps'],'Local runtime edits prevent automatic bootstrap');
  await checkoutAt(git,homeDir,dataName);
  if (!configuredHome) {
    if (await git(homeDir,['status','--porcelain'],'Cannot inspect the existing data home'))
      throw new Error('Existing data home has local edits; bootstrap cannot adopt it');
    const branch = await git(homeDir,['symbolic-ref','--short','HEAD'],'Data home requires a main checkout');
    if (branch !== 'main') throw new Error('Existing data home requires its main checkout');
    const main = await git(homeDir,['ls-remote','--exit-code','origin','refs/heads/main'],'Cannot verify published data-home revision');
    const tip = main.split(/\s/)[0];
    if (!/^[a-f0-9]{40,64}$/.test(tip)) throw new Error('Invalid published data-home revision');
    await git(homeDir,['fetch','--no-tags','--no-write-fetch-head','origin',tip],'Cannot fetch the published data home');
    await git(homeDir,['merge-base','--is-ancestor','HEAD',tip],'Unpublished data-home commits prevent bootstrap');
    await git(homeDir,['merge','--ff-only','--no-overwrite-ignore',tip],'Cannot safely update the standby data home');
  }
  const origin = await git(homeDir,['config','--get','remote.origin.url'],'Missing data-home origin');
  const remotes = new Map([['origin',dataName]]);
  if (origin !== httpsRepo(transferName)) remotes.set(httpsRepo(transferName),transferName);
  for (const [url,name] of remotes) {
    await git(homeDir,['ls-remote',url],'The Atlas service account cannot read '+name);
    await git(homeDir,['push','--dry-run','--no-verify',url,'HEAD:refs/heads/atlas-bootstrap-check-'+randomUUID()],
      'The Atlas service account needs repository write access to '+name);
  }
  const file = path.join(data,'config.json');
  let latest = {};
  if (await exists(file)) latest = JSON.parse(await fs.readFile(file,'utf8'));
  if (JSON.stringify(latest) !== JSON.stringify(config)) throw new Error('Atlas configuration changed during bootstrap; retry setup');
  const next = {...latest,repo:checkout,dataHome:configuredHome || contract.home,
    handoverDevice:device,handoverRepo:config.handoverRepo || contract.transfer};
  if (usesGh()) next.bootstrapGitHubCli = true;
  if (!configuredHome) {
    // A data-only peer cannot run general backups or acquire a Director
    // grant. Only an existing explicit director pairing can enable those.
    next.bootstrapStandby = source;
  }
  if (contract.group && !next.director)
    next.director = {device,initialDirector:source,peers:contract.group.filter(member => member !== device)};
  if (serviceUnit !== 'atlas.service') {
    next.lyraPeer = {...next.lyraPeer,serviceUnit};
    if (next.director) next.director = {...next.director,serviceUnit};
  }
  const tmp = file+'.'+randomUUID();
  try {
    await fs.writeFile(tmp,JSON.stringify(next,null,2),{flag:'wx',mode:0o600,flush:true});
    await fs.rename(tmp,file);
    if (process.platform !== 'win32') {
      const directory = await fs.open(data,'r');
      try { await directory.sync(); } finally { await directory.close(); }
    }
  } finally { await fs.rm(tmp,{force:true}); }
}
