import {createHash} from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import {atomicText,safeFile,json} from '../record-files.mjs';
import {batchBlobs} from './echo-diff.mjs';
import {planWorkspace} from './layout-data.mjs';

const marker='apps/atlas/System/layout-v1.json';
const blob=content=>createHash('sha1').update('blob '+Buffer.byteLength(content)+'\0').update(content).digest('hex');
const managed=/^(?:apps\/(?:ktesios\/Catalogue\/|atlas\/(?:Workspace\.json$|(?:Apps|Devices|Connections)\/)|athena\/(?:trees\/GTD\/|System\/Review\.json$)|chronos\/Calendars\/|mnemo\/Trees\/GTD\/|hermes\/(?:Contacts|Conversations\/WhatsApp)\/|hestia\/(?:threads\/(?:\d{4}|Undated)\/|Recovered\/)|deadalus\/Hestia\/)|devices\/[^/]+\/odysseus\/History\/)/;

// Read exactly the staged, guarded tree. A runtime may replace its files
// during a checkpoint. Only records in this immutable revision are inputs.
export async function layoutPlan(dir,tree,git) {
  const blobs=batchBlobs(path.join(dir,'.git'));
  const files=new Map();
  for(const entry of (await git(['ls-tree','-rz',tree])).split('\0').filter(Boolean)) {
    const [,id,name]=/^100(?:644|755) blob ([a-f0-9]{40})\t([\s\S]+)$/.exec(entry)||[];
    if (name) files.set(name,id);
  }
  const text=async name=>files.has(name)?blobs.read(files.get(name)):null;
  try {
    const previous=JSON.parse(await text(marker) ?? 'null');
    if (previous && previous.version!==1) throw Error('Unsupported workspace layout version');
    // An empty install or standalone media library has no workspace data
    // to migrate. Do not write main during initial peer adoption.
    if (!previous && ![...files.keys()].some(file=>/^apps\/(?:[a-z][a-z0-9-]*\/(?:Agent\/)?AGENT\.md$|athena\/trees\/|chronos\/calendar\.json|mnemo\/Core\/|hermes\/items\.json|hestia\/threads\/|deadalus\/Artifacts\/|ktesios\/System\/catalogue\.json)/.test(file)))
      return {changes:[],initial:true,count:0};
    const before=new Map(Object.entries(previous?.generated||{}));
    const planned=await planWorkspace({names:new Set(files.keys()),text});
    const desired=new Map(),changes=[];
    let guideMoves=0;
    const collisions=new Set([...files.keys()].map(k=>k.normalize('NFC').toLowerCase()));
    for (const [file,item] of planned) {
      if (item.source && !files.has(item.source)) throw Error('Missing layout source');
      const hash=item.source?files.get(item.source):blob(item.content);
      // Guides are user-editable after their initial creation.
      if (!file.endsWith('/AGENT.md') && file!=='apps/ktesios/destinations.json' &&
          !/^apps\/mnemo\/Core\/People\/[^/]+ \([a-f0-9]{12}\)\.md$/.test(file)) {
        if (!managed.test(file)) throw Error('Unexpected layout destination');
        desired.set(file,hash);
      }
      const current=files.get(file);
      if (current===hash) continue;
      const guideUpdate = ['apps/athena/Agent/AGENT.md','apps/athena/trees/GTD/AGENT.md'].includes(file) &&
        current && item.content?.startsWith((await text(file)).trimEnd()+'\n\n');
      if ((current && current!==before.get(file) && !guideUpdate) ||
          (!current && collisions.has(file.normalize('NFC').toLowerCase())))
        throw Error('Unmanaged file conflicts with generated workspace layout');
      changes.push({file,hash,from:current,...item});
      if (item.moveFrom) {
        changes.push({file:item.moveFrom,from:files.get(item.moveFrom)});
        guideMoves++;
      }
    }
    for (const [file,hash] of before) {
      if (!managed.test(file) || !/^[a-f0-9]{40}$/.test(hash)) throw Error('Unexpected generated path');
      if (desired.has(file) || !files.has(file)) continue;
      if (files.get(file)!==hash) throw Error('Keep manually changed workspace file before retiring it');
      changes.push({file,from:hash});
    }
    const content=json({version:1,generated:Object.fromEntries([...desired].sort(([a],[b])=>a<b?-1:a>b?1:0))});
    if (files.get(marker)!==blob(content)) changes.push({file:marker,content,hash:blob(content),from:files.get(marker)});
    return {changes,initial:!previous,count:planned.size,guideMoves};
  } finally {await blobs.close();}
}

export async function applyLayout(dir,plan,git,check) {
  if (!plan.changes.length) return;
  const blobs=batchBlobs(path.join(dir,'.git'));
  const applied=[];
  try {
    for (const {file,hash,from,content,source} of plan.changes) {
      const filePath=await safeFile(dir,file);
      const old=await fs.readFile(filePath).catch(e=>{if(e.code!=='ENOENT')throw e;});
      if ((old && blob(old))!==from) throw Error('Concurrent edit during workspace migration');
      if (hash) {
        const value=source?await blobs.read(hash):content;
        if (blob(value)!==hash) throw Error('Non-text workspace source');
        const reason=check(file,Buffer.byteLength(value),()=>Buffer.from(value));
        if (reason) throw Error('Workspace migration blocked by data guard: '+reason);
        await atomicText(dir,file,value);
      } else await fs.unlink(filePath);
      applied.push({file,hash,old});
    }
    await git(['--literal-pathspecs','add','-f','--pathspec-from-file=-','--pathspec-file-nul'],
      {input:applied.map(x=>x.file+'\0').join(''),timeout:300000});
    const staged=new Map((await git(['ls-files','-s','-z'])).split('\0').filter(Boolean).map(row=>{
      const tab=row.indexOf('\t');
      return [row.slice(tab+1),row.slice(7,47)];
    }));
    if(applied.some(({file,hash})=>staged.get(file)!==hash)) throw Error('Workspace migration verification failed');
  } catch(error) {
    for (const {file,hash,old} of applied.reverse()) {
      const name=await safeFile(dir,file);
      const current=await fs.readFile(name).catch(e=>{if(e.code!=='ENOENT')throw e;});
      if ((current && blob(current))!==hash) continue;
      if (old) await atomicText(dir,file,old);
      else await fs.unlink(name);
    }
    throw error;
  } finally {await blobs.close();}
}
