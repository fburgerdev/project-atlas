import {reader} from '../mnemo/lib/echo-sources/io.mjs';
import {atomicText,json,segment,digest} from '../record-files.mjs';
import {inspectText} from '../atlas/guard.mjs';

const file='System/catalogue.json';
const safeId=s=>typeof s==='string' && /^[a-zA-Z0-9_-]{1,120}$/.test(s);

// Read the catalogue and completed filing receipts only. Publishing must
// never open a document, its blob history or a user-supplied path.
export async function catalogue(directory,device) {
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
    if (f.deleted) continue;
    const job=receipts.get(f.id);
    const latest=f.versions.find(v=>v.revision===f.revision);
    const summary=job?.receipt.revision===f.revision ? job.file?.summary : undefined;
    files.push({id:f.id,path:f.path,revision:f.revision,at:latest?.at,size:latest?.size,summary,
      threadId:job?.threadId,attachmentId:job?.file?.id,mailKey:job?.file?.mailKey});
  }
  const destinations=await io.json('destinations.json');
  return sanitize({device,folder:state.folder,files,copies:destinations?.copies});
}

function sanitize(snapshot) {
  const {device,folder,files}=snapshot;
  if (!safeId(device) || typeof folder!=='string' || !Array.isArray(files)) throw Error('Invalid Ktesios catalogue');
  const current=[];
  for (const f of files) {
    if (!safeId(f.id) || !safeId(f.revision) || typeof f.path!=='string' ||
      f.path.split('/').some(s=>!s || s.startsWith('.') || /[\\:\0]/.test(s))) continue;
    if (/(?:passwords?|credentials?|private[-_ ]?keys?|secrets?|tokens?|\.(?:age|pem|key|env|kdbx)$)/i.test(f.path)) continue;
    const item={id:f.id,path:f.path,revision:f.revision,size:Number.isSafeInteger(f.size)?f.size:undefined,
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
export async function saveCatalogue(root,snapshot) {
  if (!snapshot) return;
  const content=json(sanitize(snapshot));
  if (await reader(root).text(file)!==content) await atomicText(root,file,content);
}
export function catalogueEntries(snapshot) {
  if(!snapshot) return [];
  const {device,folder,files,copies=[]}=sanitize(snapshot);
  const portable=s=>segment(s,65)===s?s:segment(s,52)+'-'+digest(s).slice(0,12);
  return files.map(f=>({
    file:'Catalogue/'+f.path.split('/').map(portable).join('/')+'.json',
    record:{device,folder,...f},
    markdown:{path:'Files/Catalogue/'+f.id+'.md',content:['# '+f.path,
      'Device '+device,'Folder '+folder,'Relative path '+f.path,
      ...copies.filter(c=>c.mode==='mirror' && (!c.prefix || f.path.startsWith(c.prefix+'/')))
        .map(c=>'Copy destination '+c.folder+(c.available?'':' (unavailable)')),
      f.summary,f.mailKey && 'Hermes attachment '+f.mailKey,f.threadId && 'Source [[Threads/'+f.threadId+']]'].filter(Boolean).join('\n\n')+'\n'}
  }));
}
