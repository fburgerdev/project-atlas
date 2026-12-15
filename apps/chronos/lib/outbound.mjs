import {rule,instances,googleRule} from './series.mjs';
import {hash,chaseSchedule} from './calendar.mjs';
import {ownedStore,googleId} from './owned-store.mjs';
import {routeEvents,version} from './owners.mjs';
import {assignEntries,manageLink} from './sources.mjs';
import {projection} from './google.mjs';

const fail=(status,message)=>Object.assign(Error(message),{status});
const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'});
const permitted=e=>!!e?.start && !!e.end && !e.readOnly && !e.id.startsWith('chase-') &&
  ['landscape','commitment','task'].includes(e.kind) && !['waiting-for','chase'].includes(e.type);
const upcoming=(e,now)=>e.recurrence ? instances(e,now).future.length>0 : e.allDay ? e.start>=day.format(now) : Date.parse(e.start)>=now.getTime();
const reviewKey=e=>version([e.id,e.title,e.project,e.when,e.start,e.notes,e.suggestion]);
// Keep old inbox and dismissal keys stable. Bind approvals to all event details.
const reviewRevision=e=>version([reviewKey(e),e.end,e.kind,e.location,e.recurrence,e.guests,e.relation,e.allDay]);
const requestHash=req=>hash(JSON.stringify(req,(_,v)=>v && typeof v==='object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v));
const valid=id=>typeof id==='string' && /^[-\w]{1,120}$/.test(id) && !Object.hasOwn(Object.prototype,id);

export function outbound({dir,core,provider,lookups,atlas,peer,now=()=>new Date()},desired) {
  const store=ownedStore(dir,core,peer);
  let chain=Promise.resolve(),refreshing,reviewing;
  function serial(fn) {
    const job=chain.then(async()=>fn(await store.load()));
    chain=job.catch(()=>{});
    return job;
  }
  async function entries(state,chase,filters) {
    const sources=await lookups();
    const rows=state.entries.map(e=>({...e,...(e.recurrence && !e.closedSeries && instances(e,now()).future[0]),owner:e.assignments?.athena?'athena':'chronos',
      ...(e.ownership==='review' && {reviewKey:reviewKey(e),reviewRevision:reviewRevision(e)})}));
    if (chase) for (const n of sources.athena?.nodes || []) {
      const when=n.details?.chaseBy;
      if (n.type!=='waiting-for' || n.archived || n.state!=='waiting' || !when) continue;
      rows.push({id:'chase-'+n.id,when,...chaseSchedule(when),title:n.details.waitingOn||n.title,
        person:n.details.person,...(n.parentId && {assignments:{athena:n.parentId}}),kind:'task',relation:'on',readOnly:true,guests:[],project:''});
    }
    return assignEntries(rows,sources,filters);
  }
  // The next occurrence today can be different from the one occupying a
  // proposed slot. For a conflict warning one overlap per series is enough.
  function overlaps(state,from,to) {
    const first=day.format(from),last=day.format(to-1);
    return state.entries.flatMap(row=>{
      if(!row.start || !row.end || row.kind==='task' || row.closedSeries) return [];
      const slot=row.recurrence?instances(row,from).future[0]:row;
      if(!slot) return [];
      const matches=row.allDay ? slot.start<=last && slot.end>first :
        Date.parse(slot.start)<to && Date.parse(slot.end)>from;
      return matches?[{...row,...slot}]:[];
    });
  }
  function queue(s,e,request={}) {
    if (!permitted(e) || !(upcoming(e,now()) || e.closedSeries && s.bases[e.id]) || s.conflicts[e.id]) return;
    const prev=s.bases[e.id],value={...projection(e),tentative:e.kind==='landscape'};
    if(e.recurrence || prev?.value.recurrence?.length) value.recurrence=googleRule(e);
    if ((prev && prev.google!==googleId(e.id)) || (e.source?.google && e.source.google!==googleId(e.id))) return;
    if (prev && version(prev.value)===version(value)) return;
    s.pending[e.id]={value,google:googleId(e.id),create:!prev,
      ...(request.origin && {origin:request.origin}),
      ...(request.guests?.length && {guests:request.guests}),...(request.meet && {meet:true})};
  }

  async function publish(state,only) {
    const s=state.sync;
    if (!provider.connected()) return;
    const account=provider.account?.();
    if (s.account && account!==s.account) throw fail(409,'Google calendar account differs from the sync journal');
    if (account && !s.account) {s.account=account; await store.saveSync(s);}
    for (const [id,job] of Object.entries(s.pending)) {
      if (only && id!==only || s.conflicts[id]) continue;
      const e=state.entries.find(row=>row.id===id);
      const deliveryConflict=()=>({id,fields:['delivery'],local:e || job.removed,request:{
        op:job.create?'create':job.value?'update':'delete',origin:job.origin,guests:job.guests,meet:job.meet,
      }});
      if (job.value && (!permitted(e) || !upcoming(e,now()) && !e.closedSeries)) {
        if (job.guests?.length || job.meet) s.conflicts[id]=deliveryConflict();
        else delete s.pending[id];
        continue;
      }
      // A deterministic provider ID makes an interrupted create safe to retry.
      // Never resolve uncertainty by reading Google, issuing a new ID or
      // automatically sending another invitation.
      if (job.attempted && (job.guests?.length || job.meet)) {
        s.conflicts[id]=deliveryConflict();
        await store.saveSync(s);
        continue;
      }
      job.attempted=true;
      await store.saveSync(s);
      let result;
      try {
        result=await provider.write(job.google,job.value,null,job.create,{...job,outbound:true});
      } catch (error) {
        if (job.value || ![404,410].includes(error.status)) {
          if ([409,412].includes(error.status) || job.guests?.length || job.meet)
            s.conflicts[id]=deliveryConflict();
          s.googleError=error.message;
          await store.saveSync(s);
          throw error;
        }
      }
      if (job.guests?.some(email=>!result?.attendees?.some(a=>a.email?.toLowerCase()===email.toLowerCase()))) {
        s.conflicts[id]=deliveryConflict();
        await store.saveSync(s);
        throw fail(503,'Google did not confirm the requested guests');
      }
      if (job.value) {
        s.bases[id]={google:job.google,value:job.value};
        e.source={...e.source,google:job.google};
        if (result?.htmlLink) e.link=result.htmlLink;
        if (result?.hangoutLink) e.meet=result.hangoutLink;
        if (job.guests) e.guests=job.guests;
      } else delete s.bases[id];
      delete s.pending[id];
      await store.commit(state);
    }
    s.googleRefreshedAt=now().toISOString();
    s.googleError=null;
    await store.saveSync(s);
  }

  async function status({sync:s}) {
    const sources={};
    for (const [name,{nodes,...info}] of Object.entries(await lookups())) {
      sources[name]={...info,refreshedAt:info.refreshedAt || s.sourceRefreshes?.[name] || null};
    }
    sources.waitingFor={...sources.athena};
    sources.mnemo={enabled:true,refreshedAt:s.refreshedAt,manageUrl:manageLink(atlas,'apps')};
    sources.google={enabled:provider.connected(),refreshedAt:s.googleRefreshedAt,error:s.googleError,manageUrl:manageLink(atlas,'connections')};
    return {connected:provider.connected(),canonical:true,sources,reviewing:!!reviewing,refreshedAt:s.refreshedAt,
      pending:Object.keys(s.pending).length,conflicts:Object.keys(s.conflicts).length,error:s.reviewError || s.googleError || null};
  }
  async function assess(batch) {
    const {choices}=await peer('classify',{events:batch.map(({id,title,when,project,notes})=>({id,title,when,project,notes}))});
    await serial(async state=>{
      const nodes=(await lookups()).athena?.nodes || [];
      const current=state.entries.filter(e=>batch.some(row=>row.id===e.id && reviewKey(row)===reviewKey(e)));
      if (!Array.isArray(choices) || current.some(e=>!choices.some(c=>c?.id===e.id))) throw Error('Incomplete review');
      routeEvents(current,nodes,choices);
      state.sync.reviewError=null;
      await store.commit(state);
    });
  }
  async function refresh(state) {
    const sources=await lookups(true);
    state.sync.sourceRefreshes||={};
    for (const [name,info] of Object.entries(sources))
      if (info.refreshedAt) state.sync.sourceRefreshes[name]=info.refreshedAt;
    const a=sources.athena;
    if (peer && a?.enabled && !a.error) {
      const batch=routeEvents(state.entries,a.nodes).slice(0,20);
      if (batch.length && !reviewing) {
        // Model latency cannot hold the calendar read/write queue.
        reviewing=assess(structuredClone(batch)).catch(()=>serial(async ({sync})=>{
          sync.reviewError='Athena calendar assignment failed. Check the model on the Athena device.';
          await store.saveSync(sync);
        })).catch(()=>console.warn('Calendar assignment deferred until both owners reconnect.'))
          .finally(()=>{reviewing=null;});
      }
    }
    for (const e of state.entries)
      if (!state.sync.pending[e.id]) queue(state.sync,e);
    state.sync.refreshedAt=now().toISOString();
    await store.commit(state);
    await publish(state);
    return {...await status(state),entryCount:state.entries.length};
  }

  async function mutate(state,req) {
    if (!valid(req?.requestId) || !['create','update','delete','resolve'].includes(req.op)) throw fail(400,'Invalid calendar request');
    const s=state.sync;
    let id=req.id || (req.op==='create' && 'entry-'+hash(req.requestId).slice(0,32));
    if (!valid(id) || id.startsWith('chase-')) throw fail(404,'Entry unavailable');
    const done=s.done[req.requestId];
    if (done) {
      if (done.fingerprint && done.fingerprint!==requestHash(req)) throw fail(409,'Request already used for a different operation');
      return {id:done.id,queued:!!s.pending[done.id],conflict:s.conflicts[done.id],replayed:true};
    }
    const fingerprint=requestHash(req);
    let old=state.entries.find(e=>e.id===id);
    if (req.op==='resolve') {
      const conflict=s.conflicts[id];
      if (!conflict || req.expectedConflictHash && req.expectedConflictHash!==hash(JSON.stringify(conflict))) throw fail(409,'Conflict changed');
      if (!['update','delete','create'].includes(req.resolution)) throw fail(400,'Missing resolution');
      delete s.conflicts[id];
      // The local removal already committed before Google rejected the delete.
      // Retry only that same provider ID after the user settles this conflict.
      const pending=s.pending[id];
      if (!old && req.resolution==='delete' && pending?.value===null && pending.google===googleId(id)) {
        s.done[req.requestId]={id,fingerprint};
        await store.saveSync(s);
        await publish(state,id);
        return {id,queued:!!s.pending[id],conflict:s.conflicts[id]};
      }
      delete s.pending[id];
      req={...req,op:req.resolution};
    }
    if (s.conflicts[id] || s.pending[id]?.attempted || s.pending[id]?.guests || s.pending[id]?.meet)
      throw fail(409,'Check pending delivery before editing');
    if (req.op==='create'?old:!old) throw fail(old?409:404,'Entry unavailable');
    if (req.guests!==undefined && (!Array.isArray(req.guests) || req.guests.length>20 ||
        req.guests.some(g=>typeof g!=='string' || !/^\S+@\S+\.\S+$/.test(g)))) throw fail(400,'Invalid invite list');
    if (old?.closedSeries) throw fail(409,'This series version has ended');
    let next=desired(old,req,id);
    if(next?.recurrence) {
      next.recurrence=rule(next);
      next.seriesId=old?.seriesId || id;
    }
    const change=old?.recurrence && (!next || next.start!==old.start || next.end!==old.end ||
      JSON.stringify(rule(old))!==JSON.stringify(next.recurrence));
    let closed;
    if(change) {
      const {previous}=instances(old,now());
      if(previous) {
        const last=old.allDay?previous.start:day.format(Date.parse(previous.start));
        if(next && (!req.changes?.start || (next.allDay?next.start:day.format(Date.parse(next.start)))<=last))
          throw fail(400,'Date the new version after the last occurrence');
        closed={...old,closedSeries:true,lastOccurrence:last,recurrence:{...rule(old),until:last}};
        state.entries[state.entries.indexOf(old)]=closed;
        delete s.pending[id];
        queue(s,closed);
        if(next) {
          id='entry-'+hash('successor:'+req.requestId).slice(0,32);
          if(state.entries.some(e=>e.id===id)) throw fail(409,'Duplicate series successor');
          next={...next,id,seriesId:old.seriesId || old.id};
          delete next.source;
          delete next.link;
          delete next.meet;
          old=undefined;
        }
      }
    }
    if ((req.guests?.length || req.meet) && (req.op!=='create' || req.google!==true || !permitted(next) || !upcoming(next,now())))
      throw fail(400,'Invitations require an explicit new dated Google event');
    if (req.google && next && !next.start) throw fail(400,'Google requires an exact date');
    if(!closed || next) delete s.pending[id];
    if (next) {
      if (Object.hasOwn(req.changes?.assignments || {},'athena')) next.ownership=next.assignments.athena?'manual':'private';
      else if (Object.hasOwn(req.changes || {},'project') && next.project!==old?.project) {
        delete next.ownership;
        if (next.assignments) { next.assignments={...next.assignments}; delete next.assignments.athena; }
      }
      const a=(await lookups()).athena;
      if (next.assignments?.athena) {
        const ids=[next.assignments.athena].flat();
        if (ids.length!==1 || !peer || !a?.enabled || a.error || ids.some(id=>!a.nodes.some(n=>n.id===id)))
          throw fail(409,'Verify the Athena attachment before saving');
      }
      if (peer && a?.enabled && !a.error) routeEvents([next],a.nodes);
      if (old) state.entries[state.entries.indexOf(old)]=next;
      else state.entries.push(next);
      queue(s,next,req);
    } else if(!closed) {
      state.entries.splice(state.entries.indexOf(old),1);
      if (s.bases[id]?.google===googleId(id) && upcoming(old,now()))
        s.pending[id]={google:googleId(id),create:false,value:null,origin:req.origin,removed:{id,title:old.title,when:old.when}};
    }
    s.done[req.requestId]={id,fingerprint};
    await store.commit(state);
    if(closed && next) await publish(state,closed.id);
    await publish(state,id);
    return {id,entry:next,queued:!!s.pending[id],pending:Object.keys(s.pending).length,conflict:s.conflicts[id]};
  }

  return {
    overlaps:(from,to)=>serial(state=>overlaps(state,from,to)),
    entries:(chase=false,filters={})=>serial(state=>entries(state,chase,filters)),lookups,
    // Source diagnostics must work even when a remote calendar cannot load.
    status:async()=>status({sync:await store.readSync()}),
    conflicts:async()=>Object.values((await store.readSync()).conflicts),
    refresh:()=>refreshing??=serial(refresh).finally(()=>{refreshing=null;}),
    retryPending:()=>serial(async state=>{
      if (Object.keys(state.sync.pending).some(id=>!state.sync.conflicts[id])) await publish(state);
    }),
    reviewed:()=>reviewing,
    drain:async()=>{await chain; await reviewing; await chain;},
    mutate:req=>serial(state=>mutate(state,req)),
    assign:({keys,target,calendar,expectedTarget,expectedEvents})=>serial(async state=>{
      if ((calendar!==undefined && (calendar!=='work' || target!==null)) || !Array.isArray(keys) || !keys.length || keys.length>500 || target!==null && typeof target!=='string')
        throw fail(400,'Choose events and a destination');
      const rows=state.entries.filter(e=>e.ownership==='review' && keys.includes(reviewKey(e)));
      if (rows.length!==keys.length || (expectedEvents && rows.some(e=>expectedEvents[reviewKey(e)]!==reviewRevision(e)))) throw fail(409,'Events changed. Reload the calendar.');
      if (target!==null) {
        const a=(await lookups(true)).athena;
        const node=a?.enabled && !a.error && a.nodes.find(n=>n.id===target && !n.archived && ['cause','area','project'].includes(n.type));
        if (!node) throw fail(409,'Choose an available cause, area or project');
        if (expectedTarget && (node.title!==expectedTarget.title || node.type!==expectedTarget.type ||
          node.workflow!==expectedTarget.workflow || node.parentId!==expectedTarget.parentId))
          throw fail(409,'Destination changed. Check the current project before deciding.');
      }
      for (const e of rows) {
        e.ownership=target?'manual':calendar || 'private';
        delete e.suggestion;
        if (target) e.assignments={...e.assignments,athena:target};
      }
      await store.commit(state);
      return {assigned:rows.length};
    }),
  };
}
