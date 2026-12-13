import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';

export const digest=value=>createHash('sha256').update(value).digest('hex');
export const json=value=>JSON.stringify(value,null,2)+'\n';

export function segment(value,limit=60) {
  const clean=String(value??'').normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'-')
    .replace(/\s+/g,' ').replace(/^[. ]+/,'').replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/i,'_$1');
  return [...clean].slice(0,limit).join('').replace(/[. ]+$/,'') || 'Untitled';
}

export async function safeFile(root,relative,create=false) {
  const parts=relative.split('/');
  if (parts.some(s=>!s || s==='.' || s==='..' || /[\\:\0]/.test(s) || /^\.git$/i.test(s))) throw Error('Invalid data path');
  let file=root;
  for (const [i,name] of parts.entries()) {
    file=path.join(file,name);
    const parent=i<parts.length-1;
    if (parent && create) await fs.mkdir(file,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST') throw e;});
    const stat=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if (stat && (parent?!stat.isDirectory():!stat.isFile())) throw Error('Unexpected file or link in data path');
  }
  return file;
}

export async function atomicText(root,relative,content) {
  const file=await safeFile(root,relative,true);
  const tmp=path.join(path.dirname(file),randomUUID()+'.tmp');
  await fs.writeFile(tmp,content,{mode:0o600,flag:'wx',flush:true});
  try { await fs.rename(tmp,file); }
  catch(e) { await fs.unlink(tmp).catch(()=>{}); throw e; }
}
