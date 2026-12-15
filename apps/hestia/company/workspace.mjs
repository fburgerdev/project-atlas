import {validDate} from '../../chronos/lib/model.mjs';
import {reviewNotes} from '../../mnemo/lib/company-review.mjs';
import {randomUUID} from 'node:crypto';
import {authorize,employee,change,check,channels,lend,access,text,key,Refusal} from '../../agora/access.mjs';
import {prepare} from './assistant.mjs';
import {view,readNote,planCase,syncInbox} from './sources.mjs';
import {digest} from './store.mjs';

const policy='organization.json';
const valid=t=>Number.isFinite(t) && t>0;
// A restored policy can have the same version counter but different grants.
// Bind in-flight work to the actual workspace, rules and current expiries too.
const fingerprint=({workspace,version,admin,employees,roles,rules,instructions,grants,exceptions},time)=>
  digest([workspace,version,admin,employees,roles,rules,instructions,grants,exceptions,
    ...[...grants,...exceptions].map(g=>g.until>time)]);
function assess(org,ctx,a,now) {
  const {id,admin}=ctx;
  let warning='';
  let effects;
  if(a.kind==='policy') {
    check(admin);
    const copy=structuredClone(org);
    change(copy,a.change,now);
    const paths=[...new Set([...org.rules,...copy.rules,...org.exceptions,...copy.exceptions].map(r=>r.path))];
    effects=copy.employees.map(p=>{
      const before=org.employees.find(e=>e.id===p.id && e.active);
      const old=before?channels(org,p.id):[];
      const next=p.active?channels(copy,p.id):[];
      const changes=paths.flatMap(path=>{
        const from=before?access(org,p.id,path,now):0;
        const to=p.active?access(copy,p.id,path,now):0;
        return from===to?[]:[{path,from,to}];
      });
      return {id:p.id,changes,old,next};
    }).filter(e=>e.changes.length || JSON.stringify(e.old)!==JSON.stringify(e.next));
  } else if(a.kind==='reminder') {
    text(a.text,240);
    check(typeof a.date==='string' && validDate(a.date),'Choose a valid date',400);
  } else if(a.kind==='lend') {
    lend(structuredClone(org),id,a,now);
  } else if(a.kind==='withdraw') {
    check(org.grants.some(g=>g.by===id && g.id===a.id));
  } else if(['note','delegate','answer','clarify','complete','email'].includes(a.kind)) {
    if(a.kind==='delegate' && a.date!==undefined) check(typeof a.date==='string' && validDate(a.date),'Choose a valid date',400);
    if(['note','delegate'].includes(a.kind)) {
      employee(org,a.to);
      check(a.to!==id);
    }
    if(a.kind==='email') {
      check(channels(org,id).includes(a.channel) && /^(Outlook|Gmail):/.test(a.channel) &&
        typeof a.to==='string' && /^[a-z0-9._%+'-]+@[a-z0-9.-]+$/i.test(a.to));
      text(a.body,18000);
      text(a.subject,240);
    } else text(a.text,2200);
    warning='Only the text below will reach the other person. Check for confidential details. Cancel to leave anything out.';
  } else if(a.kind==='file') {
    check(typeof a.path==='string' && a.path.endsWith('.md') && access(org,id,'Files/'+a.path,now)===2);
    text(a.name);
    warning='Filing can make this document visible to everyone with access to the destination.';
  } else if(a.kind==='exclude') {
    key(a.message);
  } else if(a.kind==='document') {
    text(a.body,48000);
    text(a.name);
  } else if(a.kind==='create') {
    text(a.title,500);
    if(a.parent!=null) key(a.parent);
  } else if(a.kind==='advance') {
    key(a.id);
    text(a.title,500);
    text(a.next);
  } else throw new Refusal('Unknown action',400);
  return {action:a,warning,effects};
}

export function company({store,api,workspace,model,python=false,clock=Date.now}) {
  const orgNow=()=>{
    const org=store.load(policy);
    check(org && org.workspace===workspace && org.enabled!==false,'Company access paused',503);
    org.instructions=store.load('AGENT.md',org.instructions);
    return org;
  };
  const pending=new Map(),busy=new Set();
  function audit(ctx,event,detail={}) {
    const at=clock();
    store.save('Audit/'+at+'-'+randomUUID()+'.json',{at,actor:ctx.actor,employee:ctx.id,event,...detail});
  }

  const currentFile=(id,name)=>digest(store.working(id).find(f=>f.name===name) ?? null);
  function saveDocument(ctx,thread,a,remember) {
    const {id,org,actor}=ctx;
    const revision=store.document(id,thread.id,a.name,a.body);
    // A different thread editing the same file breaks the permission to
    // continue updating it. Sharing, filing and sending are separate actions.
    if(remember) thread.autoDocument={name:a.name,version:currentFile(id,a.name)};
    else if(thread.autoDocument?.name===a.name) delete thread.autoDocument;
    const folder='Employees/'+id+'/';
    if(access(org,id,'Files/'+folder+a.name,clock())===2) {
      const candidate=store.threads(id).find(t=>!t.closed && t.proposal?.kind==='file' && t.proposal.name===a.name && t.proposal.path===folder+a.name)
        ?? store.create(id,'File '+a.name+' in Ktesios?');
      candidate.proposal={kind:'file',name:a.name,path:folder+a.name};
      store.append(candidate,'system','Review the document and its destination before filing.',actor);
    }
    return revision;
  }

  async function agent(ctx,t,verify,projection) {
    check(model,'No company model configured',503);
    const lock=ctx.id+'/'+t.id;
    check(!busy.has(lock),'Already preparing this thread',409);
    busy.add(lock);
    try {
      const expected=digest(t);
      const reply=await prepare({api,store,...ctx,thread:t,verify,python,model,
        projection:projection ?? await view(api,ctx.org,ctx.id)});
      verify();
      check(digest(store.thread(ctx.id,t.id))===expected,'Conversation changed',409);
      t.pending=false;
      delete t.proposal;
      if(reply.proposal) {
        try {
          assess(ctx.org,ctx,reply.proposal,clock());
          t.proposal=reply.proposal;
        } catch { reply.body+='\n\nThat action needs correction before it can be proposed.'; }
      }
      const a=t.proposal;
      if(a?.kind==='document' && ctx.id===ctx.actor && t.autoDocument?.name===a.name &&
          t.autoDocument.version===currentFile(ctx.id,a.name)) {
        const revision=saveDocument(ctx,t,a,true);
        audit(ctx,'automatic document revision',{revision,thread:t.id});
        delete t.proposal;
        store.append(t,'assistant',reply.body,ctx.actor);
        store.append(t,'system','Saved '+a.name+' using permission for this thread.',ctx.actor);
      } else store.append(t,'assistant',reply.body,ctx.actor);
    } finally {busy.delete(lock);}
  }
  async function dispatch(identity,input) {
    const org=orgNow();
    const ctx={...authorize(org,identity,input.as),org};
    const {id,actor,admin}=ctx;
    const generation=fingerprint(org,clock());
    const verify=()=>{
      const current=orgNow();
      authorize(current,identity,id);
      check(fingerprint(current,clock())===generation,'Access changed. Refresh first.',409);
    };
    if(input.op==='access') return {generation,actor,id};
    if(actor!==id) audit(ctx,'act as',{operation:input.op});
    if(input.op==='state') {
      const projection=await view(api,org,id);
      verify();
      syncInbox(store,id,projection.tasks);
      return {actor,id,admin,workspace,generation,model:!!model,
        ...(admin && {organization:org}),
        people:org.employees.filter(e=>e.active).map(({id,name})=>({id,name})),
        prefs:store.prefs(id),instructions:store.instructions(id),channels:channels(org,id),
        grants:org.grants.filter(g=>g.by===id && g.until>clock()),
        threads:store.threads(id).map(t=>({...t,working:busy.has(id+'/'+t.id)})),
        working:store.working(id),...projection};
    }
    if(input.op==='read') {
      const result=await readNote(api,await view(api,org,id),input.path);
      verify();
      return {text:result};
    }
    if(input.op==='brain') {
      check(model,'No company model configured',409);
      return {reviewed:await reviewNotes(store,id,model,verify,20)};
    }
    if(input.op==='stopAutoDocument') {
      const t=store.thread(id,input.thread);
      delete t.autoDocument;
      store.write(t);
      audit(ctx,'stopped automatic revisions',{thread:t.id});
      return {};
    }
    if(input.op==='preferences') {
      store.preferences(id,input);
      return {};
    }
    if(input.op==='chat' || input.op==='retry') {
      let t=input.thread ? store.thread(id,input.thread) : store.create(id,text(input.body,8000).slice(0,90));
      if(input.op==='chat') {
        delete t.proposal;
        t.pending=false;
        store.append(t,'user',text(input.body,8000),actor);
      } else check(input.thread);
      if(!model) return {thread:t.id,status:'Saved. No company model configured.'};
      try { await agent(ctx,t,verify); }
      catch {return {thread:t.id,status:'Saved. Preparation stopped. Refresh and retry.'};}
      return {thread:t.id};
    }
    if(input.op==='close' || input.op==='defer' || input.op==='reopen') {
      const t=store.thread(id,input.thread);
      t.closed=input.op==='close';
      t.resume=input.op==='defer' ? check(valid(input.until) && input.until>clock()) && input.until : 0;
      t.pending=false;
      store.write(t);
      return {};
    }
    if(input.op==='exclude') {
      const t=store.thread(id,input.thread);
      check(t.messages.some(m=>m.id===input.message));
      for(const m of t.messages) if(m.id===input.message) m.excluded=true;
      store.write(t);
      return {};
    }
    if(input.op==='preview') {
      const action=structuredClone(input.action);
      const preview=assess(org,ctx,action,clock());
      const retry=action.kind==='email' && await api.send?.inspect?.(action,verify);
      if(retry) {
        preview.duplicateRisk=true;
        preview.warning='Delivery is still unconfirmed. I recommend checking Sent first. Sending again could deliver a duplicate.';
      }
      if(action.kind==='document') {
        preview.previous=store.working(id).find(f=>f.name===action.name) ?? null;
        preview.canRemember=!!input.thread && actor===id;
      }
      const plan=['advance','create'].includes(action.kind) && await planCase(api,org,id,action);
      if(plan) preview.description=plan.description;
      if(action.kind==='file') {
        preview.document=check(store.working(id).find(f=>f.name===action.name));

      }
      if(action.kind==='exclude') {
        preview.passage=check(store.thread(id,input.thread).messages.find(m=>m.id===action.message)).body;
      }
      if(['answer','complete','clarify'].includes(action.kind)) {
        const task=check((await api.tasks()).find(t=>t.id===action.id && t.owner===id &&
          t.state!=='done' && t.history.length===action.revision));
        preview.recipient=task.from===id?task.to:task.from;
        if(preview.recipient===id)preview.warning='';
      }
      verify();
      for(const [k,v] of pending) if(v.expires<=clock()) pending.delete(k);
      check(pending.size<1000,'Too many pending changes',429);
      const token=randomUUID();
      const bind={actor,id,device:identity.device,generation,token,action,expires:clock()+300000};
      if(input.thread) {
        const t=store.thread(id,input.thread);
        bind.thread=t.id;
        bind.snapshot=digest(t);
      }
      if(retry) bind.retry=retry;
      if(plan) bind.plan=plan;
      if(action.kind==='file') bind.version=digest(preview.document);
      if(action.kind==='document') bind.previous=digest(preview.previous);
      pending.set(token,bind);
      return {...preview,token};
    }
    check(input.op==='confirm' || input.op==='cancel');
    const entry=check(pending.get(input.token),'Preview expired. Review again.',409);
    check(entry.actor===actor && entry.id===id && identity.device===entry.device);
    pending.delete(input.token);
    if(input.op==='cancel') return {};
    check(entry.expires>clock() && entry.generation===generation,'Review this change again',409);
    if(entry.retry) check(input.retry===true,'Review duplicate delivery risk first.',409);
    const a=entry.action,request=entry.token;
    const thread=entry.thread && store.thread(id,entry.thread);
    if(thread) check(digest(thread)===entry.snapshot,'Conversation changed',409);
    assess(org,ctx,a,clock());
    const remember=input.remember===true;
    if(remember) check(thread && actor===id && a.kind==='document');
    if(a.kind==='document') check(currentFile(id,a.name)===entry.previous,'Document changed. Review again.',409);
    audit(ctx,'approved',{request,kind:a.kind,actionHash:digest(a),remember});
    let result={};
    if(a.kind==='policy' || a.kind==='lend' || a.kind==='withdraw') {
      if(a.kind==='policy') change(org,a.change,clock());
      else if(a.kind==='lend') { lend(org,id,a,clock()); org.version++; }
      else {org.grants=org.grants.filter(g=>g.id!==a.id);org.version++;}
      org.audit.push({actor,at:clock(),kind:a.kind,request});
      if(a.kind==='policy' && a.change.kind==='company') store.save('AGENT.md',org.instructions);
      delete org.instructions;
      store.save(policy,org);
    } else if(a.kind==='note') {
      const target=store.create(a.to,'Message from '+employee(org,id).name,request);
      store.append(target,'handoff',a.text,id,request);
    } else if(a.kind==='document') {
      result.revision=saveDocument(ctx,thread ?? {id:request},a,remember);
      if(thread) store.write(thread);
    } else if(a.kind==='exclude') {
      check(thread.messages.find(m=>m.id===a.message)).excluded=true;
      store.write(thread);
    } else if(a.kind==='file') {
      const file=check(store.working(id).find(f=>f.name===a.name));
      check(digest(file)===entry.version,'File changed. Preview again.',409);
      result.receipt=await api.file(a.path,file.body);
      verify();
    } else if(a.kind==='email') {
      check(api.send,'This connection has no sending adapter.',503);
      await api.send(a,request,{retry:entry.retry,verify});
      verify();
    } else if(entry.plan) {
      const {description,...command}=entry.plan;
      result.receipt=await api.edit(command);
      verify();
    } else {
      const task=await api.assign({op:a.kind,from:id,to:a.kind==='reminder'?id:a.to,date:a.date,text:a.text,id:a.id,revision:a.revision,request});
      verify();
      if(thread && ['delegate','reminder'].includes(a.kind)) {
        const latest=store.thread(id,thread.id);
        if(!latest.task) {
          latest.task=task.id;
          store.write(latest);
        }
      }
      syncInbox(store,id,[task]);
      result.task=task.id;
    }
    if(thread) {
      const latest=store.thread(id,thread.id);
      if(latest.proposal && digest(latest.proposal)===digest(a)) delete latest.proposal;
      store.append(latest,'system','Confirmed · '+a.kind,actor);
    }
    audit(ctx,'applied',{request});
    return result;
  }

  let reviewing=false;
  async function review() {
    if(reviewing) return;
    reviewing=true;
    try {
      const org=orgNow(),generation=fingerprint(org,clock());
      const tasks=await api.tasks();
      for(const user of org.employees.filter(e=>e.active)) {
        const id=user.id;
        const verify=()=>check(fingerprint(orgNow(),clock())===generation);
        verify();
        syncInbox(store,id,tasks.filter(t=>t.from===id || t.to===id));
        if(!model || !store.prefs(id).background) continue;
        const thread=store.threads(id).find(t=>t.pending && !t.closed && !(t.resume>clock()));
        if(!thread) {
          try {await reviewNotes(store,id,model,verify,1);} catch { /* Retry without advancing the checkpoint. */ }
        }
        if(thread) {
          try { await agent({actor:id,id,admin:false,org},thread,verify); }
          catch { /* Leave pending. A later check revalidates the assignment. */ }
        }
      }
    } finally {reviewing=false;}
  }
  return {dispatch,review};
}
