import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {conversation,digest,segment} from '../../record-files.mjs';

const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'});
const streams=['messages.jsonl','tools.jsonl','events.jsonl','usage.jsonl','references.json'];
const lines=raw=>raw.split('\n').filter(Boolean).map(s=>JSON.parse(s));

function folder(root,meta,create=false) {
  const name=day.format(meta.createdAt).replaceAll('-','/')+' '+segment(meta.title,46)+' '+digest(meta.id).slice(0,12);
  let dir=root;
  for(const s of name.split('/')) {
    dir=path.join(dir,s);
    const info=fs.lstatSync(dir,{throwIfNoEntry:false});
    if(info && !info.isDirectory()) throw Error('Linked thread directory');
    if(!info && create) fs.mkdirSync(dir,{mode:0o700});
  }
  return dir;
}

function read(dir,name) {
  const file=path.join(dir,name);
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat) return;
  if(!stat.isFile() || stat.nlink!==1) throw Error('Linked conversation record');
  return fs.readFileSync(file,'utf8');
}
function write(dir,name,bytes) {
  if(read(dir,name)===bytes) return;
  const file=path.join(dir,name);
  const temp=file+'.'+randomUUID()+'.tmp';
  fs.writeFileSync(temp,bytes,{flag:'wx',mode:0o600});
  fs.renameSync(temp,file);
}
function combine(parts) {
  const rows=[...lines(parts['messages.jsonl']||''),...lines(parts['events.jsonl']||'')].sort((a,b)=>a.index-b.index);
  for(const {index,position,part} of lines(parts['tools.jsonl']||'')) rows[index].parts.splice(position,0,part);
  for(const {index,tier,durationMs} of lines(parts['usage.jsonl']||'')) {
    if(tier!==undefined) rows[index].tier=tier;
    if(durationMs!==undefined) rows[index].durationMs=durationMs;
  }
  return rows.map(({index,...message},i)=>{
    if(i!==index) throw Error('Conversation order changed');
    return message;
  });
}

// Verify the logical message stream against the handover envelope before
// accepting a generation. During a restart a partial write can be rebuilt.
export function readConversation(root,meta,raw) {
  const dir=folder(root,meta,true);
  const stamp=digest(raw);
  const prior=JSON.parse(read(dir,'generation.json')||'null');
  const current={};
  if(prior?.id===meta.id && prior.stamp===stamp) {
    for(const name of streams) if(prior.hashes[name]) {
      const bytes=read(dir,name);
      if(bytes===undefined || digest(bytes)!==prior.hashes[name]) throw Error('Conversation checksum mismatch');
      current[name]=bytes;
    }
    return combine(current);
  }
  const original=lines(raw);
  conversation('',raw,(name,value)=>{current[name]=typeof value==='string'?value:JSON.stringify(value);});
  const rows=combine(current);
  if(!isDeepStrictEqual(original,rows)) throw Error('Conversation reconstruction failed');
  const hashes={};
  for(const name of streams) {
    const bytes=read(dir,name);
    if(bytes!==undefined && bytes!==current[name] && (!prior || digest(bytes)!==prior.hashes[name]))
      throw Error('Unexpected conversation edit');
    if(current[name]!==undefined) {
      write(dir,name,current[name]);
      hashes[name]=digest(current[name]);
    } else if(bytes!==undefined) fs.unlinkSync(path.join(dir,name));
  }
  write(dir,'generation.json',JSON.stringify({id:meta.id,stamp,hashes}));
  return rows;
}

export function forgetConversation(root,meta) {
  const dir=folder(root,meta);
  const prior=JSON.parse(read(dir,'generation.json')||'null');
  if(prior?.id!==meta.id) return;
  for(const name of streams) {
    const bytes=read(dir,name);
    if(bytes!==undefined && digest(bytes)===prior.hashes[name]) fs.unlinkSync(path.join(dir,name));
  }
  fs.unlinkSync(path.join(dir,'generation.json'));
  try {fs.rmdirSync(dir);} catch(e) {if(e.code!=='ENOTEMPTY') throw e;}
}
