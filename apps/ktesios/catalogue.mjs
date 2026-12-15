import {reader} from '../mnemo/lib/echo-sources/io.mjs';
import {atomicText,json,segment,digest,safeFile} from '../record-files.mjs';
import {inspectText} from '../atlas/guard.mjs';

import fs from 'node:fs/promises';
import path from 'node:path';
import {label,summaryFor} from './summary.mjs';
const safeId=s=>typeof s==='string' && /^[a-zA-Z0-9_-]{1,120}$/.test(s);

// Only the Ktesios scan may request analysis. Publication reads cached summaries.
export async function catalogue(directory,device,{generate=false}={}) {
  const io=reader(directory);
  const state=await io.json('catalogue.json');
  if (!state?.folder) return null;
  const receipts=new Map();
  for(const name of await io.names('filing')) {
    if (!/^[\da-f-]{36}\.json$/.test(name)) continue;
    const job=await io.json('filing/'+name);
    if (!job?.receipt?.fileId || !job.located) continue;
    receipts.set(job.receipt.fileId,job);
  }
  const files=[];
  for (const f of state.files) {
    if (f.deleted || (f.upload && /^(inbox|trash)\//.test(f.path)) || !eligible(f) || inspectText(f.path)) continue;
    const job=receipts.get(f.id);
    const latest=f.versions.find(v=>v.revision===f.revision);
    const summary=job?.receipt.revision===f.revision ? job.file?.summary : undefined;
    const info=summary ? {summary,basis:'filing'} : await summaryFor(directory,f,latest,io,generate);
    files.push({id:f.id,path:f.path,revision:f.revision,at:latest?.at,size:latest?.size,summary:info.summary,basis:info.basis,
      threadId:job?.threadId,attachmentId:job?.file?.id,mailKey:job?.file?.mailKey});
  }
  const destinations=await io.json('destinations.json');
  return sanitize({device,folder:state.folder,files,copies:destinations?.copies});
}

function eligible(f) {
  if(!safeId(f.id) || !safeId(f.revision) || typeof f.path!=='string')return false;
  return !f.path.split('/').some(s=>!s || s.startsWith('.') || /[\\:\x00-\x1f]/.test(s) ||
    /passwords?|credentials?|private[-_ ]?keys?|secrets?|tokens?|api[-_ ]?keys?|recovery[-_ ]?codes?|2fa[-_ ]?recovery/i.test(s) ||
    /^(config|private|id_rsa|id_ed25519)([._ -]|$)|^node_modules$|\.(age|pem|key|env|kdbx|pfx|p12|ini|sqlite3?|db|ppk|jks|keystore)$/i.test(s));
}

function sanitize(snapshot) {
  const {device,folder,files}=snapshot;
  if (!safeId(device) || typeof folder!=='string' || !Array.isArray(files)) throw Error('Invalid Ktesios catalogue');
  const current=[];
  for (const f of files) {
    if(!eligible(f))continue;
    const item={id:f.id,path:f.path,revision:f.revision,size:Number.isSafeInteger(f.size)?f.size:undefined,
      basis:['filing','topics','symbols','structure','metadata','fallback'].includes(f.basis)?f.basis:'metadata',
      at:typeof f.at==='string'?f.at:undefined,summary:typeof f.summary==='string'?f.summary.slice(0,2000):undefined,
      mailKey:/^[a-f0-9]{64}$/.test(f.mailKey)?f.mailKey:undefined,
      threadId:safeId(f.threadId)?f.threadId:undefined,attachmentId:safeId(f.attachmentId)?f.attachmentId:undefined};
    if (!inspectText(json(item))) current.push(item);
  }
  if (inspectText(folder)) throw Error('Cannot publish Ktesios root');
  const copies=(snapshot.copies || []).filter(c=>['archive','mirror'].includes(c.mode) &&
    typeof c.folder==='string' && typeof c.prefix==='string' && !inspectText(c.folder+' '+c.prefix))
    .map(({mode,folder,prefix,available})=>({mode,folder,prefix,available:available===true}));
  return {device,folder,...(copies.length?{copies}:{}),files:current.sort((a,b)=>a.id.localeCompare(b.id))};
}

// Generated namespace. JSON-encoded scalar values are valid YAML and preserve unusual filenames.
const marker='---\nowner: "ktesios"\n';
const portable=s=>segment(s,65)===s?s:segment(s,52)+'-'+digest(s).slice(0,12);
const fold=s=>s.normalize('NFC').toLowerCase();
export function catalogueEntries(snapshot) {
  if(!snapshot)return [];
  const {device,folder,files,copies=[]}=sanitize(snapshot);
  const paths=new Map(),claimed=new Set();
  // Reserve directories before files, including a real folder called "example.pdf.md".
  function reserve(parent,part,suffix='') {
    const base=parent+'/'+portable(part);
    let rel=base+suffix;
    for(let i=0;claimed.has(fold(rel));i++)rel=base+'-'+digest(part+'/'+i).slice(0,12)+suffix;
    claimed.add(fold(rel));
    return rel;
  }
  const parents=files.map(f=>{
    let parent='Files';
    for(const dir of f.path.split('/').slice(0,-1)){
      const key=parent+'/'+dir;
      if(!paths.has(key))paths.set(key,reserve(parent,dir));
      parent=paths.get(key);
    }
    return parent;
  });
  return files.map((f,i)=>{
    const file=reserve(parents[i],path.posix.basename(f.path),'.md');
    const ext=path.posix.extname(f.path).slice(1).toLowerCase();
    const type=({__proto__:null,pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',m4a:'audio/mp4',
      md:'text/markdown',txt:'text/plain',json:'application/json',html:'text/html',svg:'image/svg+xml',
      docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})[ext] || 'application/octet-stream';
    const {summary,...metadata}=f;
    const record={device,folder,...metadata,type,download:'/files/'+f.id+'/versions/'+f.revision};
    const header=Object.entries(record).filter(([,v])=>v!==undefined).map(([k,v])=>k+': '+JSON.stringify(v)).join('\n');
    const location=path.posix.dirname(f.path);
    const fallback=label(f.path)+' is stored in '+(location==='.'?'the collection root':location)+
      (ext?' ('+ext.toUpperCase()+')':'')+'.';
    const body=['# '+path.posix.basename(f.path),summary?.trim()||fallback,
      ...copies.filter(c=>c.mode==='mirror' && (!c.prefix || f.path.startsWith(c.prefix+'/')))
        .map(c=>'Copy destination '+c.folder+(c.available?'':' (unavailable)')),
      f.threadId && 'Source Threads/'+f.threadId].filter(Boolean).join('\n\n');
    return {file,record,markdown:{path:file,content:marker+header+'\n---\n\n'+body+'\n'}};
  });
}

export function proxyRecord(content) {
  if(!content?.startsWith(marker) || inspectText(content))return;
  const end=content.indexOf('\n---\n',marker.length);
  if(end<0)return;
  try {
    const record=Object.fromEntries(content.slice(marker.length,end).split('\n').map(line=>{
      const i=line.indexOf(': ');
      return [line.slice(0,i),JSON.parse(line.slice(i+2))];
    }));
    if(sanitize({...record,files:[record]}).files.length)return record;
  } catch { return; }
}

export async function* proxyTree(io,dir='Files') {
  for(const name of await io.names(dir)){
    if(name.startsWith('.') || !name.endsWith('.md'))continue;
    const file=dir+'/'+name;
    const content=await io.text(file);
    if(content?.startsWith(marker))yield {path:file,content};
  }
  for(const name of await io.names(dir,true)){
    if(!name.startsWith('.'))yield* proxyTree(io,dir+'/'+name);
  }
}

export async function saveCatalogue(root,snapshot) {
  if(!snapshot)return;
  const entries=catalogueEntries(snapshot);
  const io=reader(root);
  const obsolete=new Set();
  for await(const entry of proxyTree(io))obsolete.add(entry.path);
  let written=0;
  for(const {file,markdown} of entries){
    obsolete.delete(file);
    const prev=await io.text(file);
    if(prev===markdown.content)continue;
    await atomicText(root,file,markdown.content);
    written++;
  }
  const dirs=new Set();
  for(const file of obsolete){
    const target=await safeFile(root,file);
    // A case-only rename can already have replaced this path on Windows.
    if(entries.some(e=>fold(e.file)===fold(file))){
      const names=await fs.readdir(path.dirname(target));
      if(!names.includes(path.basename(file)))continue;
    }
    await fs.unlink(target);
    for(let dir=path.posix.dirname(file);dir!=='Files';dir=path.posix.dirname(dir))dirs.add(dir);
  }
  for(const dir of [...dirs].sort((a,b)=>b.length-a.length))
    await fs.rmdir(path.join(root,dir)).catch(e=>{if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code))throw e;});
  // Retire only the old exported snapshot, never the storage engine's catalogue.json.
  const legacy=await io.json('System/catalogue.json');
  if(legacy?.device && Array.isArray(legacy.files))await fs.unlink(await safeFile(root,'System/catalogue.json'));
  return {count:entries.length,written,removed:obsolete.size};
}

export async function reconcileProxies(root,device) {
  const snapshot=await catalogue(root,device,{generate:true});
  return saveCatalogue(root,snapshot);
}
