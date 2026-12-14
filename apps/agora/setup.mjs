import fs from 'node:fs';
import path from 'node:path';
import {bootstrap,change,check} from './access.mjs';
import {records} from '../hestia/company/store.mjs';

export function checkSettings({address,hostname,port,cert,key,provider,outlook=[],gmail=[],workflow='oater'}) {
  check(typeof workflow==='string' && /^[a-z0-9][a-z0-9-]*$/.test(workflow) && workflow!=='gtd','Choose a company workflow');
  check(/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(address));
  check(/^[a-z0-9.-]+\.ts\.net$/.test(hostname) && Number.isInteger(port) && port>=443 && port<65536);
  check([cert,key].every(f=>typeof f==='string' && path.isAbsolute(f)),'Absolute certificate and key paths required');
  if(provider) {
    const url=new URL(provider.url);
    check((url.protocol==='https:' || url.protocol==='http:' && ['localhost','127.0.0.1'].includes(url.hostname))
      && !url.username && !url.password && typeof provider.model==='string' && provider.model.trim(),'Check company provider configuration');
  }
  for(const accounts of [outlook,gmail]) {
    check(Array.isArray(accounts) && accounts.every(a=>typeof a.mailbox==='string' && typeof a.tokenFile==='string' &&
      path.isAbsolute(a.tokenFile)),'Supply each mailbox with an absolute token file path');
  }
}

// Explicit, one-time bootstrap. Missing policy after setup must fail closed,
// including after restoring the data home on another server.
export function setupCompany(dir,source) {
  const config=JSON.parse(fs.readFileSync(path.join(dir,'config.json'),'utf8'));
  check(config.instance===path.basename(dir) && !config.profile && !config.bootstrapStandby &&
    !config.director && !fs.existsSync(path.join(dir,'director-paired')) &&
    config.run.includes('agora') && config.run.includes('athena'),'Use a standalone named server with Agora and Athena');
  const home=path.join(dir,'data-project-atlas');
  const relative=path.relative(fs.realpathSync(home),fs.realpathSync(source));
  check(relative.startsWith('..'+path.sep) || path.isAbsolute(relative),'Keep the setup file outside the data repository');
  const {admin,changes=[],...settings}=JSON.parse(fs.readFileSync(source,'utf8'));
  checkSettings(settings);
  const file=path.join(dir,'company.local.json');
  check(!fs.existsSync(file),'Company already configured');
  const root=path.join(dir,'data-project-atlas/apps/agora/Company');
  const store=records(root);
  if(!store.load('organization.json')) {
    check(!fs.existsSync(root) || fs.readdirSync(root).length===0,'Restore the existing company policy before continuing');
    check(admin,'Initial administrator required');
    const org=bootstrap(config.instance,admin);
    for(const action of changes) change(org,action);
    fs.mkdirSync(root,{recursive:true,mode:0o700});
    store.save('AGENT.md',org.instructions);
    delete org.instructions;
    store.save('organization.json',org);
  } else check(!admin && changes.length===0 && store.load('organization.json').workspace===config.instance,
    'Existing company policy. Supply only the local server settings.');
  fs.writeFileSync(file,JSON.stringify(settings,null,2),{flag:'wx',mode:0o600,flush:true});
}
