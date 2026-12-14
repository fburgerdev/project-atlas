import fs from 'node:fs';
import path from 'node:path';
import {bootstrap,change,check} from './access.mjs';
import {records} from '../hestia/company/store.mjs';

// Explicit, one-time bootstrap. Missing policy after setup must fail closed,
// including after restoring the data home on another server.
export function setupCompany(dir,source) {
  const config=JSON.parse(fs.readFileSync(path.join(dir,'config.json'),'utf8'));
  check(config.instance===path.basename(dir) && !config.profile && !config.bootstrapStandby &&
    !config.director && !fs.existsSync(path.join(dir,'director-paired')) &&
    config.run.includes('agora') && config.run.includes('athena'),'Use a standalone named server with Agora and Athena');
  const {admin,changes=[],...settings}=JSON.parse(fs.readFileSync(source,'utf8'));
  const file=path.join(dir,'company.local.json');
  check(!fs.existsSync(file),'Company already configured');
  const root=path.join(dir,'data-project-atlas/apps/agora/Company');
  const store=records(root);
  if(!store.load('organization.json')) {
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
