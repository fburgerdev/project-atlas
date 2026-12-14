import {employeeCalendar} from '../../chronos/lib/employee-calendar.mjs';
import {publishedEcho} from '../../atlas/echo-publish.mjs';
import {reader} from '../../mnemo/lib/echo-sources/io.mjs';
import {publishedMail,employeeChats} from '../../hermes/lib/correspondence.mjs';
import {channels,access,check,inside,resource} from '../../agora/access.mjs';
import {digest} from './store.mjs';

export function sources({echo,home,athena,ktesios,workflow='oater'}) {
  check(typeof workflow==='string' && /^[a-z0-9][a-z0-9-]*$/.test(workflow) && workflow!=='gtd');
  async function owner(suffix='',body) {
    const result=await fetch(new URL('/api/trees/'+workflow+suffix,athena),{
      redirect:'error',signal:AbortSignal.timeout(6000),
      ...(body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
    check(result.ok,'Athena unavailable or work changed. Refresh first.',result.status===409?409:503);
    return result.json();
  }
  return {
    async file(name,body) {
      const url=new URL('/api/files',ktesios);
      url.searchParams.set('path',name);
      const res=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{'content-type':'application/octet-stream'},body});
      check(res.ok,'Ktesios could not file the document',409);
      return res.json();
    },
    tree:async()=>({...await owner(),workflow}),
    tasks:()=>owner('/delegations'),
    assign:body=>owner('/delegations',body),
    edit:body=>owner('',body),
    snapshot:()=>publishedEcho(echo),
    open:file=>publishedEcho(echo,file),
    mail:async connections=>{
      if(!connections.length) return [];
      const io=reader(home);
      const rows=connections.some(c=>/^(Gmail|Outlook):/.test(c)) ? await publishedMail(io,'apps/hermes/',{connections}) : [];
      if(connections.some(c=>c.startsWith('WhatsApp:')))
        rows.push(...employeeChats(await io.json('apps/hermes/messages.json'),connections));
      return rows;
    },
    guidance:async id=>{
      const io=reader(home);
      const guidance=[];
      for(const folder of ['Company','Employees/'+id]) {
        const base='apps/deadalus/'+folder+'/Hestia';
        for(const activity of await io.names(base,true)) {
          const note=await io.text(base+'/'+activity+'/Instructions.md');
          if(note) guidance.push({activity,note:note.slice(0,3000)});
        }
      }
      return guidance;
    }
  };
}

export function visibleTree(org,id,tree) {
  const paths=new Map();
  function locate(n,seen=new Set()) {
    if(paths.has(n.id)) return paths.get(n.id);
    check(!seen.has(n.id));
    seen.add(n.id);
    const root=n.parent ? locate(check(tree.nodes.find(x=>x.id===n.parent)),seen) : 'Productivity/'+tree.workflow;
    const name=resource(root+'/'+n.id);
    paths.set(n.id,name);
    return name;
  }
  for(const node of tree.nodes) locate(node);
  return tree.nodes.flatMap(n=>{
    const level=access(org,id,paths.get(n.id));
    if(!level) return [];
    const parent=n.parent && access(org,id,paths.get(n.parent)) ? n.parent : null;
    return [{id:n.id,title:n.title,type:n.type,state:n.state,parent,level,
      ...(id===org.admin && {path:paths.get(n.id)})}];
  });
}

// Never use the complete Echo as an agent working directory. Aggregates,
// indexes and communication records require their own provenance checks.
export async function view(api,org,id) {
  const unavailable=[];
  const attempt=async (name,fn,fallback)=>{
    try {return await fn();} catch {unavailable.push(name); return fallback;}
  };
  const allowed=channels(org,id);
  const [snapshot,tree,all,mail]=await Promise.all([
    attempt('Echo',api.snapshot,{files:[]}),attempt('Athena',api.tree,{nodes:[]}),
    attempt('Assignments',api.tasks,[]),attempt('Hermes',()=>api.mail(allowed),[])]);
  const files=snapshot.files.filter(f=>inside(f,'Knowledge') && f.endsWith('.md') &&
    !/(^|\/)(?:README|AGENT|Index)\.md$/i.test(f) && access(org,id,f));
  const tasks=all.filter(t=>t.from===id || t.to===id)
    .map(t=>({...t,history:t.history.map(({hash,...event})=>event)}));
  const inbox=mail.filter(m=>allowed.includes(m.channel)).sort((a,b)=>b.date-a.date);
  return {files,calendar:employeeCalendar(tasks,id),sha:snapshot.sha,nodes:visibleTree(org,id,tree),tasks,mail:inbox,unavailable};
}

export async function readNote(api,projection,name) {
  check(projection.files.includes(name));
  const file=await api.open(name);
  check(file.sha===projection.sha,'Echo changed. Refresh first.',409);
  // Suppress generated navigation to other notes, including link labels.
  return file.text.replace(/!?\[[^\]\n]*\]\([^\n]*?\)|\[\[.*?\]\]/g,'').slice(0,48000);
}

export async function planCase(api,org,id,action) {
  const tree=await api.tree();
  const nodes=visibleTree(org,id,tree);
  if(action.kind==='create') {
    const parent=action.parent ? check(nodes.find(n=>n.id===action.parent && n.level===2)) : null;
    if(!parent) check(access(org,id,'Productivity/'+tree.workflow)===2);
    const type=action.type;
    check(Object.hasOwn(tree.definition.types,type) && tree.definition.types[type].parents.includes(parent?.type ?? null),'Choose a valid workflow parent',409);
    return {revision:tree.revision,op:'add',type,title:action.title,parent:parent?.id ?? null,
      description:'Create '+type+' “'+action.title+'”'+(parent?' in “'+parent.title+'”':'')};
  }
  const node=check(nodes.find(n=>n.id===action.id && n.level===2));
  check(tree.definition.types[node.type].transitions[node.state]?.includes(action.next),'Unavailable transition',409);
  let description='Change “'+node.title+'” from '+node.state+' to '+action.next;
  check(node.state===action.state && node.title===action.title,'Work changed. Review again.',409);
  const rule=tree.definition.types[node.type].advanceNext;
  if(rule && action.next===rule.on) {
    const current=tree.nodes.find(n=>n.id===node.id);
    const next=tree.nodes.slice(tree.nodes.indexOf(current)+1).find(n=>n.type===current.type && n.parent===current.parent);
    if(next && next.state===rule.from) {
      check(nodes.some(n=>n.id===next.id && n.level===2),'Cannot advance this workflow');
      description+=' and activate “'+next.title+'”';
    }
  }
  return {revision:tree.revision,op:'transition',id:node.id,state:action.next,description};
}

export function syncInbox(store,id,tasks) {
  const threads=store.threads(id);
  for(const task of tasks) {
    const tid=digest(['assignment',task.id,id]);
    const t=threads.find(t=>t.task===task.id) ?? store.create(id,task.history[0].text.slice(0,100),tid,task.history[0].at);
    t.task=task.id;
    for(const event of task.history) {
      if(t.messages.some(m=>m.id===event.request)) continue;
      t.pending=event.from!==id && task.owner===id && task.state!=='done';
      store.append(t,'handoff',event.text,event.from,event.request);
    }
  }
}
