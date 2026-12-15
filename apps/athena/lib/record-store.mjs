// The paired profile belongs to the running app. The separate Git checkout
// belongs to Atlas. Never have the two writers share a folder.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {areaRanks} from './gtd-review.mjs';
import {segment} from '../../record-files.mjs';

export const paired=dir=>path.basename(path.dirname(path.resolve(dir)))==='paired-apps';
const hash=data=>createHash('sha256').update(data).digest('hex');
const key=s=>s.normalize('NFC').toLowerCase();
const allowed=/^(?:trees\/GTD\/(?:[^/]+\/)*(?:cause\.json|project\.json|area\.json|[^/]+\.(?:action|wait|idea|calendar))|Calendars\/(?:Work|Personal|Review)\/(?:\d{4}\/\d\d|Undated)\/[^/]+\.calendar)$/;

function location(dir,relative,create=false) {
  const parts=relative.split('/');
  let file=dir;
  for(const [i,name] of parts.entries()) {
    if(!name || name.startsWith('.') || /[\\:\0]/.test(name)) throw Error('Invalid record path');
    file=path.join(file,name);
    const parent=i<parts.length-1;
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if (stat && (parent?!stat.isDirectory():!stat.isFile() || stat.nlink!==1)) throw Error('Linked record path');
    if (!stat && parent && create) fs.mkdirSync(file,{mode:0o700});
  }
  return file;
}
function replace(file,data) {
  const tmp=file+'.'+randomUUID()+'.tmp';
  try {
    fs.writeFileSync(tmp,data,{flag:'wx',flush:true,mode:0o600});
    fs.renameSync(tmp,file);
  } finally { fs.rmSync(tmp,{force:true}); }
}
function content(file) {
  try {return fs.readFileSync(file,'utf8');}
  catch(e) {if(e.code!=='ENOENT') throw e;}
}

function split(tree,calendar,app) {
  const used=new Set(), parents=new Map(), files=new Map();
  function save(prefix,title,suffix,row) {
    const stem=prefix+segment(title);
    let file=stem+suffix;
    if (used.has(key(file))) file=stem+' - '+hash(row.id).slice(0,12)+suffix;
    if (used.has(key(file)) || !allowed.test(file)) throw Error('Duplicate or invalid record path');
    used.add(key(file));
    files.set(file,JSON.stringify(row,null,2)+'\n');
    return file;
  }
  const plan={};
  if (tree) {
    const ranks=areaRanks(tree.nodes),paths=new Map();
    const active=tree.nodes.filter(n=>!n.archived && !['done','resolved','completed','cancelled'].includes(n.state));
    for (const type of ['cause','area','project','waiting-for','next-action','someday']) {
      for (const row of active.filter(n=>n.type===type)) {
        let parent=parents.get(row.parent) || '';
        if (type==='cause') parent='Causes/';
        if (type==='area') parent=ranks.has(row.id)?ranks.get(row.id)+'. ':'Unordered/';
        if (type==='waiting-for' && !parent) parent='Waiting For/';
        if (type==='someday') parent='Someday/';
        const suffix={cause:'/cause.json',area:'/area.json',project:'/project.json','waiting-for':'.wait','next-action':'.action',someday:'.idea'}[type];
        const file=save('trees/GTD/'+parent,row.title,suffix,row);
        paths.set(row.id,file);
        parents.set(row.id,suffix.startsWith('/')?file.slice('trees/GTD/'.length,-suffix.length)+'/' : parent);
      }
    }
    plan.tree={...tree,nodes:tree.nodes.map(n=>paths.has(n.id)?{record:paths.get(n.id)}:{inline:n})};
  }
  if (calendar) plan.calendar={...calendar,entries:calendar.entries.map(e=>{
    const stamp=String(e.start||'').slice(0,10);
    const date=/^\d{4}-\d\d-\d\d$/.test(stamp)?stamp:'';
    const cat=e.ownership==='private'?'Personal':e.ownership==='work'?'Work':'Review';
    const [target,...others]=[e.assignments?.athena].flat();
    const prefix=app==='athena'?'trees/GTD/'+(!others.length && parents.get(target)||'')+(date?date+' ':''):
      'Calendars/'+cat+'/'+(date?date.replaceAll('-','/')+' ':'Undated/');
    return {record:save(prefix,e.title,'.calendar',e)};
  })};
  return {files,plan};
}

// The original single-file representation is the atomic handover envelope.
// A new envelope can also arrive from an older peer. Its hash fences a
// partially written generation. Publish the index last, after verifying
// the reconstructed payload, and only retire known unmodified files.
export function ownerRecords(dir,app) {
  const treeFile=app==='athena'?location(dir,'trees/gtd.json'):null;
  const raw={tree:treeFile?content(treeFile):undefined,calendar:content(location(dir,'calendar.json'))};
  const source=hash(JSON.stringify(raw));
  const index=location(dir,'System/owner-records.json',true);
  const old=JSON.parse(content(index) || 'null');
  if(old && old.version!==1) throw Error('Unknown owner record version');
  const read=file=>{
    if(!allowed.test(file)) throw Error('Invalid owner record');
    return content(location(dir,file));
  };
  function join(plan,hashes) {
    function item({record,inline}) {
      if(!record) return inline;
      const bytes=read(record);
      if(!bytes || hash(bytes)!==hashes[record]) throw Error('Changed or missing owner record. Check the last verified backup.');
      return JSON.parse(bytes);
    }
    const result={};
    if(plan.tree) result.tree={...plan.tree,nodes:plan.tree.nodes.map(item)};
    if(plan.calendar) result.calendar={...plan.calendar,entries:plan.calendar.entries.map(item)};
    return result;
  }
  if (old?.source===source) {
    const result=join(old.plan,old.hashes);
    if(hash(JSON.stringify(result))!==old.check) throw Error('Owner index changed');
    return result;
  }
  const tree=raw.tree && JSON.parse(raw.tree),calendar=raw.calendar && JSON.parse(raw.calendar);
  if(app==='chronos' && calendar?.format!==2) return {calendar};
  const {files,plan}=split(tree,calendar,app);
  const hashes={};
  for (const [file,bytes] of files) {
    hashes[file]=hash(bytes);
    const prior=read(file);
    if(prior===bytes) continue;
    if(prior!==undefined && old && old.hashes[file]!==hash(prior))
      throw Error('Owner record has conflicting changes');
    // A profile may have been seeded with an older generated checkpoint.
    if(prior!==undefined && !old && JSON.parse(prior).id!==JSON.parse(bytes).id)
      throw Error('Unrecognized record in seeded profile');
    replace(location(dir,file,true),bytes);
  }
  const result=join(plan,hashes);
  const check=hash(JSON.stringify({tree,calendar}));
  if(hash(JSON.stringify(result))!==check) throw Error('Incomplete owner record conversion');
  const current=new Set([...files.keys()].map(key));
  for (const [file,previous] of Object.entries(old?.hashes || {})) {
    if(current.has(key(file))) continue;
    const prior=read(file);
    if(prior===undefined) continue;
    if(hash(prior)!==previous) throw Error('Refusing to retire edited record');
    fs.unlinkSync(location(dir,file));
  }
  replace(index,JSON.stringify({version:1,source,plan,hashes,check}));
  return result;
}
