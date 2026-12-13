import {catalogueEntries} from '../ktesios/catalogue.mjs';
import privacy from '../odysseus/src/main/privacy.js';
import path from 'node:path';
import {segment,json,digest} from '../record-files.mjs';
import {reviewGtd} from '../athena/lib/gtd-review.mjs';
import {publishedChats} from '../mnemo/lib/echo-sources/hermes.mjs';

export const guides={
  atlas:'Track installed apps, owners and registered devices. Hand over explicitly. Investigate unavailable owners. Keep credentials encrypted and keys local.',
  athena:'Read the selected tree guide. Use the current revision and the Athena API. Link each item once. Ask via Hestia before guessing an assignment or changing priorities.',
  chronos:'Read Calendars/Personal for private dates and Calendars/Work for independent work dates. Athena owns attached dates. Publish upcoming calendar events one way, excluding waits and chases. Keep tentative slots available.',
  mnemo:'Maintain current knowledge and the reasons behind decisions. Distinguish exploration from decisions. Ask before adding an inferred personal lesson. Preserve useful context before retiring a note.',
  hestia:'Use the owning app for each action. Treat past messages as evidence. Personal conversations are silent context. Ask before starting new work or sending anything. Check uncertain deliveries before offering to retry.',
  hermes:'Each conversation has one original. Use contact indexes for navigation. Keep personal traffic silent and archived chats out. Never send without approval in Hestia.',
  deadalus:'Use instructions by app and capability. Preserve original, final and intermediate evidence. Distinguish feedback on the proposal from feedback on the content. Iterate only when approved.',
  ktesios:'Keep the catalogue aligned with authoritative files. Wait for a cleanup decision and verify the configured archive before removal. Use recoverable trash when none is configured.',
  odysseus:'Keep sessions per device and credentials per profile. Never record private or sensitive visits. Respect pins and manual placement.'
};
const gtd='Area priority follows numbered folders starting at zero. Unordered areas have no priority. Keep one area.json per area and one project.json per project. Prefer project actions. Use .action, .wait and .calendar files inside the relevant project or area. Put independent waits in Waiting For and ideas in Someday. No active action means pause, including when waiting. Resume only if the missing action was the only condition. Keep background in Mnemo. Use explicit instructions for projects and priorities. Ask about ambiguous links. Never replay a historical request.';
const berlin=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'});
const day=value=>Number.isFinite(+new Date(value)) ? berlin.format(new Date(value)) : 'Undated';
const fileDay=value=>day(value).replaceAll('-','/');
const ended=n=>n.archived || ['done','resolved','completed','cancelled'].includes(n.state);
const alias=s=>String(s||'').normalize('NFC').replace(/\.md$/i,'').trim().toLowerCase();
const norm=s=>s.normalize('NFC').toLowerCase();

export async function planWorkspace({names,text}) {
  const planned=new Map(),claimed=new Set();
  const read=async name=>JSON.parse(await text(name) ?? 'null');
  const put=(name,data,source)=>{
    if (claimed.has(norm(name))) throw Error('Duplicate workspace destination');
    claimed.add(norm(name));
    planned.set(name,source ? {source}:{content:typeof data==='string'?data:json(data)});
  };
  const title=(prefix,value,suffix,id)=>{
    const stem=prefix+segment(value);
    return stem+(claimed.has(norm(stem+suffix))?' - '+digest(String(id)).slice(0,12):'')+suffix;
  };
  const installed=new Set([...names].filter(n=>n.startsWith('apps/')).map(n=>n.split('/')[1]));
  if (installed.size) installed.add('atlas');
  if (installed.has('athena')) installed.add('mnemo');
  if ([...names].some(n=>/^devices\/[^/]+\/odysseus\//.test(n))) installed.add('odysseus');
  for (const [app,guide] of Object.entries(guides)) {
    const file='apps/'+app+'/AGENT.md';
    if (installed.has(app) && !names.has(file))
      put(file,'# '+app+'\n\n'+guide+'\n');
  }
  const registry=await read('apps/atlas/registry.json');
  if (registry) {
    const {apps,connections,deviceNames,deviceSsh,...workspace}=registry;
    const ledger=await read('apps/atlas/app-owners.json');
    put('apps/atlas/Workspace.json',workspace);
    for(const [id,name] of Object.entries(deviceNames || {}))
      put(title('apps/atlas/Devices/',name,'.device',id),{id,name,ssh:deviceSsh?.[id]});
    for(const app of apps || [])
      put(title('apps/atlas/Apps/',app.name,'.app',app.id),{...app,owner:ledger?.owners?.[app.id]});
    for(const c of connections || []) {
      const {id,name,provides,status,kind,handedTo}=c;
      put(title('apps/atlas/Connections/',name,'.connection',id),{id,name,provides,status,kind,handedTo});
    }
  }

  // Keep the existing root spelling on case-insensitive hosts.
  const gt='apps/athena/trees/GTD/', brain='apps/mnemo/Trees/GTD/';
  const tree=await read('apps/athena/trees/gtd.json');
  const owners=new Map(),review=[];
  if (tree) {
    const {nodes}=tree;
    const findings=reviewGtd(tree,'');
    if (['duplicateId','cycle','missingParent'].some(k=>findings.issues[k].length))
      throw Error('Repair the GTD tree before moving its records');
    const guide=gt+'AGENT.md';
    if (!names.has(guide)) put(guide,'# GTD\n\n'+gtd+'\n');
    const rank=nodes.find(n=>n.type==='horizon-30000')?.details?.order || [];
    const ranked=rank.map(line=>alias(line.match(/\[\[([^|#\]]+)/)?.[1]?.split('/').pop()));
    const active=nodes.filter(n=>!ended(n));
    const targets=new Set(active.filter(n=>n.type==='project').map(n=>n.id));
    const links=new Map(findings.waits.map(w=>[w.id,w.projects.filter(id=>targets.has(id))]));
    const note=n=>{
      const name='apps/mnemo/'+n.details?.path;
      return name.startsWith('apps/mnemo/Core/') && names.has(name) ? name : undefined;
    };
    for(const [kind,file] of [['horizon-50000','Purpose.md'],['horizon-40000','Vision.md']]) {
      const n=nodes.find(n=>n.type===kind);
      if (n) put(gt+file,n.details?.text || '# '+n.title+'\n',note(n));
    }
    for(const type of ['area','project']) for(const n of active.filter(n=>n.type===type)) {
      let parent=owners.get(n.parent)||'';
      if (type==='area') {
        const labels=[n.title,n.details?.path?.split('/').pop()].map(alias);
        const position=ranked.findIndex(x=>x && labels.includes(x));
        parent=position>=0 ? position+'. ' : 'Unordered/';
      }
      const suffix='/'+type+'.json';
      const dest=title(gt+parent,n.title,suffix,n.id);
      const dir=dest.slice(gt.length,-suffix.length);
      owners.set(n.id,dir+'/');
      const {details,...item}=n;
      put(dest,{...item,repo:details?.repo});
      const knowledge=brain+dir+(type==='area'?'/Area.md':'.md');
      put(knowledge,'# '+n.title+'\n',note(n));
    }
    for (const n of active) {
      const extension={'waiting-for':'.wait','next-action':'.action',someday:'.idea'}[n.type];
      if (!extension) continue;
      const candidates=links.get(n.id)||[];
      let parent=n.parent;
      if (!tree.waitLinkImport && !parent && candidates.length===1) parent=candidates[0];
      if (!parent && candidates.length>1) review.push({id:n.id,candidates});
      const dir=n.type==='someday'?'Someday/':owners.get(parent) || (n.type==='waiting-for'?'Waiting For/':'');
      owners.set(n.id,dir);
      put(title(gt+dir,n.title,extension,n.id),{...n,parent});
    }
  }
  const ids=new Set();
  for (const app of ['athena','chronos']) {
    const saved=await read('apps/'+app+'/calendar.json');
    if (!saved || (app==='chronos' && saved.format!==2)) continue;
    for (const e of saved.entries) {
      if(!e.id || ids.has(e.id)) throw Error('Overlapping calendar owners or missing ID');
      ids.add(e.id);
      if (e.readOnly || e.id.startsWith('chase-')) continue;
      const date=String(e.start||'').slice(0,10);
      const prefix=/^\d{4}-\d\d-\d\d$/.test(date)?date.replaceAll('-','/')+' ':'Undated/';
      const links=[e.assignments?.athena].flat().filter(id=>owners.has(id));
      let base;
      if (app==='athena') {
        if (links.length!==1) review.push({id:e.id,candidates:links});
        base=gt+(links.length===1?owners.get(links[0]):'')+date.replace(/[^0-9-]/g,'')+' ';
      } else {
        const calendar=e.ownership==='private'?'Personal':e.ownership==='work'?'Work':'Review';
        base='apps/chronos/Calendars/'+calendar+'/'+prefix;
      }
      put(title(base,e.title,'.calendar',e.id),e);
    }
  }
  if (review.length) put('apps/athena/System/Review.json',review);
  const catalogue=await read('apps/ktesios/System/catalogue.json');
  for (const {file,record} of catalogueEntries(catalogue)) put('apps/ktesios/'+file,record);
  if (catalogue && !names.has('apps/ktesios/destinations.json'))
    put('apps/ktesios/destinations.json',{primary:{device:catalogue.device,folder:catalogue.folder},copies:[]});
  await communications({names,read,put,title});
  await history({names,read,text,put,title});
  return planned;
}

async function communications({names,read,put,title}) {
  const root='apps/hermes/';
  const people=(await read(root+'contacts.json'))?.nodes || [];
  const addresses=new Map(),index=new Map(),unconfirmed=new Map();
  for(const person of people) {
    const org=person.type!=='person';
    const dest=title(root+'Contacts/'+(org?'Organizations/':'People/'),person.title,org?'.org':'.contact',person.id);
    const record={...person,messages:[]};
    index.set(dest,record);
    for(const a of [...(person.emails||[]),...(person.phones||[]).map(n=>n.replace(/\D/g,''))]) {
      const key=alias(a);
      if (key) addresses.set(key,addresses.has(key)?null:record);
    }
  }
  function attach(address,file,when,sent,key) {
    const identity=alias(address);
    if (!identity) return;
    let contact=addresses.get(identity);
    if (!contact) {
      if (!unconfirmed.has(identity)) unconfirmed.set(identity,{identity,messages:[]});
      contact=unconfirmed.get(identity);
    }
    contact.messages.push({file:file.slice(root.length),date:when,sent,key});
  }
  const store=await read(root+'items.json');
  function add(row) {
    const file=row.receipt?.file;
    if (!file?.startsWith('Conversations/') || !names.has(root+file)) return;
    for(const address of new Set((row.participants || []).map(p=>p.email)))
      attach(address,root+file,row.date,!!(row.sent||row.fromMe));
  }
  for(const history of Object.values(store?.gmailHistory||{}))
    for(const mail of Object.values(history.messages||{})) add(mail);
  for(const mail of Object.values(store?.outlookHistory||{})) add(mail);

  const chats=publishedChats(await read(root+'messages.json'));
  const days=new Map();
  for(const m of Object.values(chats.messages).sort((a,b)=>a.date-b.date)) {
    if (!Number.isFinite(m.date)) continue;
    const jid=m.chat.replace(/@s\.whatsapp\.net$/,'');
    const stamp=day(m.date);
    const dest=root+'Conversations/WhatsApp/'+segment(jid)+'/'+stamp.slice(0,4)+'/'+stamp+'.jsonl';
    if (!days.has(dest)) days.set(dest,[]);
    days.get(dest).push(JSON.stringify(m));
    attach(jid,dest,m.date,m.fromMe,m.id);
  }
  for(const [file,lines] of days) put(file,lines.join('\n')+'\n');
  for(const [key,person] of unconfirmed) index.set(root+'Contacts/Unconfirmed/'+digest(key).slice(0,20)+'.contact',person);
  for(const [file,person] of index) {
    person.messages.sort((a,b)=>a.date-b.date);
    if (person.type==='group') person.people=people.filter(p=>p.parentIds?.includes(person.id) || p.parentId===person.id).map(p=>p.id);
    put(file,person);
  }
}

function conversation(folder,raw,put) {
  const streams={messages:[],events:[],tools:[],usage:[]};
  const files=[];
  for (const [index,line] of raw.split('\n').entries()) {
    if (!line.trim()) continue;
    const {parts,durationMs,tier,...message}=JSON.parse(line);
    const ref={messageId:message.id,index,ts:message.ts};
    if (Array.isArray(parts)) {
      message.parts=[];
      for (const [position,part] of parts.entries()) {
        if (part.type==='tool') streams.tools.push({...ref,position,part});
        else message.parts.push(part);
      }
    } else if (parts!==undefined) message.parts=parts;
    if (tier!==undefined || durationMs!==undefined) streams.usage.push({...ref,durationMs,tier});
    if (message.files?.length) files.push({...ref,files:message.files});
    streams[message.event?'events':'messages'].push({...message,index});
  }
  for(const [name,rows] of Object.entries(streams)) {
    if (rows.length) put(folder+name+'.jsonl',rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  }
  if (files.length) put(folder+'references.json',files);
}

async function history({names,read,text,put,title}) {
  const folders=new Map();
  for (const file of names) {
    const match=/^apps\/hestia\/threads\/([^/]+)\/thread\.json$/.exec(file);
    if (!match) continue;
    const t=await read(file);
    if (t.id!==match[1]) continue;
    const stamp=fileDay(t.createdAt);
    const folder='apps/hestia/threads/'+stamp+' '+segment(t.title,46)+' '+digest(t.id).slice(0,12)+'/';
    folders.set(t.id,folder);
    put(folder+'thread.json',null,file);
    const draft=await read('apps/hestia/drafts/'+t.id+'.json');
    if (draft?.text) put(folder+'draft.md',draft.text);
  }
  for(const file of names) {
    const message=/^apps\/hestia\/threads\/([^/]+)\/(messages\.jsonl|artifacts\.json|(?:versions|artifacts)\/[^/]+\.(?:md|html|txt|svg|rtf|json))$/i.exec(file);
    if(message && folders.has(message[1])) {
      const dest=message[2].replace(/^versions\//,'Artifacts/Versions/').replace(/^artifacts\//,'Artifacts/');
      const folder=folders.get(message[1]);
      if (dest==='messages.jsonl') conversation(folder,await text(file),put);
      else put(folder+dest,null,file);
    }
    const example=/^apps\/deadalus\/Artifacts\/([^/]+)\/(.+\.md)$/.exec(file);
    if (example) {
      const [,type,rest]=example;
      const base='apps/deadalus/Hestia/'+segment(type)+'/';
      const dated=rest.replace(/^(\d{4})-(\d{2})-(\d{2})/,'$1/$2/$3');
      put(base+(rest==='Pool.md'?'Instructions.md':'Evidence/'+dated),null,file);
    }
    const device=/^devices\/([^/]+)\/odysseus\/history\.json$/.exec(file);
    if(device) {
      const days=new Map();
      for(const row of await read(file)) {
        if (!privacy.visible(row) || !row.lastVisit) continue;
        let url;
        try {url=new URL(row.url);} catch {continue;}
        if (!['http:','https:'].includes(url.protocol)) continue;
        const dest=path.posix.dirname(file)+'/History/'+fileDay(row.lastVisit)+'.jsonl';
        if (!days.has(dest)) days.set(dest,[]);
        days.get(dest).push(JSON.stringify({url:url.origin+url.pathname,title:row.title,lastVisit:row.lastVisit,visits:row.visits}));
      }
      for(const [dest,rows] of days) put(dest,rows.join('\n')+'\n');
    }
  }
  const plans=await read('apps/hestia/talos/plans.json');
  if(Array.isArray(plans)) for (const p of plans) {
    if (['merged','deleted','superseded','cancelled','done'].includes(p.status)) continue;
    put(title('apps/hestia/Recovered/',p.title,'.md',p.id),'# '+p.title+'\n\nRecovered from retired Talos. Verify current repository state before resuming.\n\n'+(p.markdown||'')+'\n');
  }
}
