import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {inspectText,TEXT_LIMIT} from '../../atlas/guard.mjs';
import {check,key,text} from '../../agora/access.mjs';

export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function records(root) {
  // All path components are constants, checked IDs or UTC dates. No user titles.
  function file(name,create=false) {
    let dir=root;
    const parts=name.split('/');
    for(const part of parts.slice(0,-1)) {
      dir=path.join(dir,part);
      if(create && !fs.existsSync(dir)) fs.mkdirSync(dir,{mode:0o700});
      const stat=fs.lstatSync(dir,{throwIfNoEntry:false});
      check(!stat || stat.isDirectory());
    }
    const target=path.join(root,name);
    const stat=fs.lstatSync(target,{throwIfNoEntry:false});
    check(!stat || stat.isFile());
    return target;
  }
  function load(name,defaultValue) {
    const target=file(name);
    if(!fs.existsSync(target)) return defaultValue;
    const data=fs.readFileSync(target,'utf8');
    return name.endsWith('.md') ? data : JSON.parse(data);
  }
  function save(name,value) {
    const target=file(name,true);
    const content=name.endsWith('.md') ? value : JSON.stringify(value,null,2)+'\n';
    check(!inspectText(content) && Buffer.byteLength(content)<TEXT_LIMIT,'Remove sensitive material or split the document',400);
    const tmp=target+'.'+randomUUID()+'.tmp';
    fs.writeFileSync(tmp,content,{mode:0o600,flag:'wx',flush:true});
    fs.renameSync(tmp,target);
  }
  function files(prefix,ext) {
    const dir=path.dirname(file(prefix+'/check'));
    if(!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir,{recursive:true,withFileTypes:true})
      .filter(f=>f.isFile() && f.name.endsWith(ext))
      .map(f=>path.relative(root,path.join(f.parentPath,f.name)).split(path.sep).join('/'));
  }
  const folder=id=>'Employees/'+key(id);
  const threads=id=>files(folder(id)+'/Threads','.json').map(name=>load(name));
  const prefs=id=>load(folder(id)+'/preferences.json',{focus:false,background:true,compact:false});
  const instructions=id=>load(folder(id)+'/AGENT.md','');
  function thread(id,tid) {
    return check(threads(id).find(t=>t.id===key(tid)));
  }
  function create(id,title,tid=randomUUID(),at=Date.now()) {
    return {id:key(tid),owner:key(id),title:text(title,160),at,messages:[],closed:false};
  }
  function write(t) {
    const date=new Date(t.at).toISOString().slice(0,10).replaceAll('-','/');
    save(folder(t.owner)+'/Threads/'+date+'/'+key(t.id)+'.json',t);
  }
  function append(t,role,body,actor,ref=randomUUID()) {
    if(t.messages.some(m=>m.id===ref)) return;
    t.messages.push({id:key(ref),role,body:text(body,48000),actor,at:Date.now()});
    t.closed=false;
    write(t);
  }
  function preferences(id,{focus,compact,background,instructions}) {
    check(typeof instructions==='string' && instructions.length<=12000);
    save(folder(id)+'/AGENT.md',instructions);
    save(folder(id)+'/preferences.json',{focus:!!focus,compact:!!compact,background:!!background});
  }
  function working(id) {
    return files(folder(id)+'/Working Files','.md').map(name=>({name:path.basename(name),body:load(name)}));
  }
  function document(id,tid,name,body) {
    check(/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,80}\.md$/u.test(name),'Use a simple Markdown file name',400);
    const content=text(body,48000);
    const revision=digest([tid,name,content]);
    const dir=folder(id);
    save(dir+'/Versions/'+key(tid)+'/'+revision+'.md',content);
    save(dir+'/Working Files/'+name,content);
    return revision;
  }
  return {load,save,threads,thread,create,write,append,prefs,instructions,preferences,working,document};
}
