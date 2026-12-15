import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {atomicText,digest,json,safeFile} from '../record-files.mjs';
import {inspectText} from '../atlas/guard.mjs';

const parser=fileURLToPath(new URL('./describe.py',import.meta.url));
function documentInfo(root,kind,bytes) {
  return new Promise((resolve,reject)=>{
    const child=execFile('python3',['-B',parser,kind],{timeout:10000,maxBuffer:65536,windowsHide:true,
      env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,
        PYTHONPATH:path.join(root,'tools/usr/lib/python3/dist-packages')}},
      (error,out)=>{if(error) return reject(error);
        try {resolve(JSON.parse(out));} catch(e){reject(e);}
      });
    child.stdin.on('error',()=>{});
    child.stdin.end(bytes);
  });
}
export function label(name) {
  const title=path.posix.parse(name).name.replace(/[_\s]+/g,' ').replace(/[\x00-\x1f<>[\]\x60]/g,'').trim();
  return '“'+(title || 'Untitled')+'”';
}
async function describe(root,name,b) {
  const kind=path.extname(name).slice(1).toLowerCase();
  const title=label(name);
  if(['pdf','docx','pptx','xlsx'].includes(kind)) {
    const {count,unit,topics,text}=await documentInfo(root,kind,b);
    const format={pdf:'PDF',docx:'Word document',pptx:'presentation',xlsx:'workbook'}[kind];
    const intro=title+' is a '+format+' with '+count+' '+unit+(count===1?'':'s')+'.';
    return {summary:intro+(topics.length?' Topics in the extracted text include '+topics.join(', ')+'.':''),
      basis:topics.length?'topics':text?'structure':'metadata'};
  }
  if(b.length>=24 && b.readUInt32BE(0)===0x89504e47)
    return {summary:title+' is a PNG image measuring '+b.readUInt32BE(16)+' × '+b.readUInt32BE(20)+' pixels.',basis:'metadata'};
  if(b.length>4 && b.readUInt16BE(0)===0xffd8) {
    for(let i=2;i+9<b.length && b[i]===255;i+=2+b.readUInt16BE(i+2)){
      if([192,193,194,195].includes(b[i+1]))
        return {summary:title+' is a JPEG image measuring '+b.readUInt16BE(i+7)+' × '+b.readUInt16BE(i+5)+' pixels.',basis:'metadata'};
    }
  }
  if(kind==='m4a'){
    const i=b.indexOf('mvhd');
    if(i>0 && i+24<b.length && !b[i+4] && b.readUInt32BE(i+16))
      return {summary:title+' is an audio recording lasting '+Math.round(b.readUInt32BE(i+20)/b.readUInt32BE(i+16))+' seconds.',basis:'metadata'};
  }
  if(/^(py|js|ts|tsx|cpp|hpp|h|mjs|jsx)$/.test(kind)){
    const names=[...b.toString('utf8',0,65536).matchAll(/^\s*(?:export\s+)?(?:async\s+)?(?:class|struct|def|function|interface|enum)\s+([a-zA-Z]\w{1,40})\b/gm)].map(m=>m[1]).slice(0,4);
    if(names.length)return {summary:title+' defines '+names.join(', ')+'.',basis:'symbols'};
  }
  return {basis:'metadata'};
}

// Private cache. Never trust a path from the working directory for extraction.
export async function summaryFor(root,file,version,io,generate) {
  if(!/^[a-f0-9]{64}$/.test(version?.hash))return {};
  const key='summaries/'+file.id+'.json';
  const cached=await io.json(key).catch(()=>null);
  if(cached?.revision===file.revision && cached.path===file.path && cached.format===1 &&
    (!cached.retry || !generate || cached.retry>Date.now()))return cached;
  if(!generate)return {};
  let result;
  try {
    if(version.size>64*1024*1024)result={basis:'metadata'};
    else {
      const bytes=await fs.readFile(await safeFile(root,'blobs/'+version.hash));
      if(digest(bytes)!==version.hash)throw Error('Version mismatch');
      result=await describe(root,file.path,bytes);
      if(result.summary && inspectText(result.summary))result={basis:'metadata'};
    }
  } catch {
    result={basis:'fallback',retry:Date.now()+86400000};
  }
  await atomicText(root,key,json({...result,revision:file.revision,path:file.path,format:1}));
  return result;
}
