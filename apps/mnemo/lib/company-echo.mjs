import fs from 'node:fs/promises';
import path from 'node:path';
import {reader} from './echo-sources/io.mjs';
import {inspectText} from '../../atlas/guard.mjs';

// Company threads are evidence, never personal Athena instructions. Keep
// actor labels, exclude private passages and avoid exporting login bindings.
export async function companyEcho(home,output) {
  const io=reader(home);
  const base='apps/agora/Company';
  const org=await io.json(base+'/organization.json');
  if(!org) return;
  for(const person of org.employees) {
    if(!/^[a-z0-9][a-z0-9_-]*$/.test(person.id)) throw Error('Invalid employee');
    const folder=base+'/Employees/'+person.id;
    const dest=path.join(output,'Threads','Employees',person.id);
    async function publish(rel,content) {
      if(!content || inspectText(content)) return;
      const file=path.join(dest,rel);
      await fs.mkdir(path.dirname(file),{recursive:true});
      await fs.writeFile(file,content,{flag:'wx'});
    }
    await publish('AGENT.md',await io.text(folder+'/AGENT.md'));
    async function visit(rel,depth) {
      if(depth<3) {
        for(const part of await io.names(folder+'/Threads/'+rel,true))
          if(/^\d{2,4}$/.test(part)) await visit(rel+part+'/',depth+1);
        return;
      }
      for(const name of await io.names(folder+'/Threads/'+rel)) {
        if(!/^[a-z0-9_-]+\.json$/.test(name)) continue;
        const t=await io.json(folder+'/Threads/'+rel+name);
        if(t?.owner!==person.id) throw Error('Mismatched employee thread');
        const messages=t.messages.filter(m=>!m.excluded && m.role!=='system');
        if(!messages.length) continue;
        const body=messages.map(m=>'## '+m.role+' · '+m.actor+' · '+new Date(m.at).toISOString()+'\n\n'+m.body).join('\n\n');
        await publish(rel+name.replace(/\.json$/,'.md'),'# Conversation · '+person.id+'\n\n'+body+'\n');
      }
    }
    await visit('',0);
  }
}
