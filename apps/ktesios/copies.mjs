import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {safeFile,atomicText,json,digest} from '../record-files.mjs';

const marker='.ktesios-copy';
const within=(a,b)=>{const rel=path.relative(a,b);return !rel || !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep);};
async function root(folder) {
  if(typeof folder!=='string' || !path.isAbsolute(folder) || path.resolve(folder)!==folder ||
     path.relative(await fs.realpath(folder),folder) || !(await fs.lstat(folder)).isDirectory())
    throw Error('Choose an existing, connected folder without links.');
}
async function config(dir) {
  const name=await safeFile(dir,'destinations.json');
  try {
    const data=JSON.parse(await fs.readFile(name,'utf8'));
    if(!Array.isArray(data.copies)) throw Error('Invalid copy destinations');
    return data;
  } catch(e) {if(e.code!=='ENOENT') throw e; return {copies:[]};}
}
async function verify(copy) {
  await root(copy.folder);
  const mark=await safeFile(copy.folder,marker);
  if(!copy.token || await fs.readFile(mark,'utf8')!==copy.token) throw Error('Destination identity changed');
}
async function saveCopy(store,copy,file,relative,cache) {
  await verify(copy);
  const dest=await safeFile(copy.folder,relative,true);
  const signature=async()=>{
    const stat=await fs.stat(dest,{bigint:true}).catch(e=>{if(e.code!=='ENOENT') throw e;});
    if(stat) return [file.id,file.revision,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/');
  };
  if(cache?.get(dest) && cache.get(dest)===await signature()) return;
  const bytes=await store.read(file.id,file.revision);
  const checksum=digest(bytes);
  const previous=await fs.readFile(dest).catch(e=>{if(e.code!=='ENOENT') throw e;});
  if(previous && digest(previous)===checksum) {
    if(cache) cache.set(dest,await signature());
    return;
  }
  if(previous && copy.mode==='archive') throw Error('An existing archive copy differs');
  const temp=path.join(path.dirname(dest),randomUUID()+'.tmp');
  try {
    await fs.writeFile(temp,bytes,{flag:'wx',flush:true,mode:0o600});
    await verify(copy);
    await fs.rename(temp,dest);
    if(digest(await fs.readFile(dest))!==checksum) throw Error('Copy verification failed');
    if(cache) cache.set(dest,await signature());
  } finally {await fs.rm(temp,{force:true});}
}

export function replication(dir,store) {
  let chain=Promise.resolve();
  const cache=new Map();
  const serial=fn=>{
    const task=chain.then(fn);
    chain=task.catch(()=>{});
    return task;
  };
  return {
    primary:folder=>serial(async()=>{
      const state=await config(dir);
      if(state.copies.length) throw Error('Disconnect copies before changing the primary folder.');
      await store.configure(folder);
    }),
    configure:input=>serial(async()=>{
      const state=await config(dir);
      if(input.remove) {
        state.copies=state.copies.filter(c=>c.id!==input.remove);
      } else {
        const {folder,mode,prefix=''}=input;
        const source=await store.list();
        if(!source.available) throw Error('Connect the primary folder first.');
        if(!['mirror','archive'].includes(mode) || typeof prefix!=='string' || prefix &&
            (mode==='archive' || prefix.split('/').some(s=>!s || s.startsWith('.') || /[\\:\0]/.test(s)))) throw Error('Invalid copy settings.');
        await root(folder);
        for(let parent=folder;parent!==path.dirname(parent);parent=path.dirname(parent)) {
          if(await fs.lstat(path.join(parent,'.git')).catch(e=>{if(e.code!=='ENOENT') throw e;}))
            throw Error('Choose a destination outside Git.');
        }
        if([dir,source.folder,...state.copies.map(c=>c.folder)].some(p=>within(p,folder)||within(folder,p)))
          throw Error('Storage folders must be separate.');
        if((await fs.readdir(folder)).length) throw Error('Choose an empty dedicated destination.');
        const token=randomUUID();
        await fs.writeFile(path.join(folder,marker),token,{flag:'wx',mode:0o600});
        state.copies.push({id:randomUUID(),folder,token,mode,prefix});
      }
      await atomicText(dir,'destinations.json',json(state));
    }),
    list:async()=> (await config(dir)).copies.map(({token,...row})=>row),
    run:()=>serial(async()=>{
      const state=await config(dir);
      if(!state.copies.length) return;
      const source=await store.list();
      if(!source.available) throw Error('Primary storage offline.');
      for(const copy of state.copies) {
        try {
          await verify(copy);
          if(copy.mode==='mirror') {
            for(const f of source.files) {
              if(f.deleted || (f.upload && /^(inbox|trash)\//.test(f.path)) || copy.prefix && !f.path.startsWith(copy.prefix+'/')) continue;
              await saveCopy(store,copy,f,f.path,cache);
            }
          }
          copy.available=true;
        } catch {copy.available=false;}
      }
      await atomicText(dir,'destinations.json',json(state));
    }),
    trash:id=>serial(async()=>{
      const archives=(await config(dir)).copies.filter(c=>c.mode==='archive');
      if(!archives.length) return store.trash(id);
      const file=(await store.list()).files.find(f=>f.id===id && !f.deleted);
      if(!file) throw Error('File unavailable');
      for(const archive of archives) {
        try {await saveCopy(store,archive,file,file.id+'/'+file.revision+'/'+file.path);}
        catch {throw Error('Archive unavailable or unverified. The file stays in place.');}
      }
      return store.trash(id,file.revision);
    }),
    drain:()=>chain
  };
}
