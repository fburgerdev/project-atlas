import {randomUUID} from 'node:crypto';

export class Refusal extends Error {
  constructor(message='Access unavailable',status=403) { super(message); this.status=status; }
}
export function check(value,message,status) {
  if (!value) throw new Refusal(message,status);
  return value;
}
export function text(value,max=120) {
  check(typeof value==='string' && value.trim() && value.length<=max && !value.includes('\0'),'Invalid text',400);
  return value.trim();
}
export function key(value) {
  check(typeof value==='string' && /^[a-z0-9][a-z0-9_-]{0,79}$/.test(value) &&
    !Object.hasOwn(Object.prototype,value),'Invalid ID',400);
  return value;
}
export const inside=(resource,folder)=>resource===folder || resource.startsWith(folder+'/');
export function resource(value) {
  const name=text(value,650);
  check(name===value && !/[\\:\x00-\x1f]/.test(name) &&
    name.split('/').every(p=>p && !p.startsWith('.') && p.trim()===p) &&
    ['Knowledge','Files','Productivity'].includes(name.split('/')[0]),'Invalid resource',400);
  return name;
}

export function bootstrap(workspace,admin) {
  const org={workspace:key(workspace),version:1,admin:key(admin.id),roles:[{id:'company',name:'Company'}],
    employees:[],rules:[],grants:[],exceptions:[],instructions:'',relaxed:[],audit:[]};
  change(org,{kind:'employee',...admin,roles:['company'],active:true});
  return org;
}

export function employee(org,id) {
  return check(org.employees.find(p=>p.id===id && p.active));
}

export function identify(org,{login,device}) {
  const matches=org.employees.filter(p=>p.active && p.login===login && p.devices.includes(device));
  check(matches.length===1);
  return matches[0].id;
}

export function membership(org,id) {
  const roles=new Set();
  for(let role of employee(org,id).roles) {
    while(role && !roles.has(role)) {
      roles.add(role);
      role=check(org.roles.find(r=>r.id===role)).parent;
    }
  }
  return roles;
}

export function channels(org,id) {
  const roles=membership(org,id);
  return [...new Set([...employee(org,id).channels,...org.roles
    .filter(r=>id===org.admin || roles.has(r.id)).flatMap(r=>r.channels || [])])];
}

function base(org,id,path,now) {
  const roles=membership(org,id);
  if(id===org.admin) return 2;
  let level=0;
  for(const role of roles) {
    const rules=org.rules.filter(rule=>rule.role===role && inside(path,rule.path));
    rules.sort((a,b)=>b.path.length-a.path.length);
    level=Math.max(level,rules[0]?.level ?? 0);
  }
  for(const rule of org.exceptions)
    if(rule.until>now && rule.to===id && inside(path,rule.path)) level=Math.max(level,rule.level);
  return level;
}

export function access(org,id,path,now=Date.now()) {
  resource(path);
  const own=base(org,id,path,now);
  if(own) return own;
  return org.grants.some(g=>g.to===id && g.until>now && inside(path,g.path) &&
    org.employees.some(p=>p.id===g.by && p.active) && base(org,g.by,path,now)>0) ? 1 : 0;
}

// A grant cannot spring back to life after the issuer loses and regains access.
export function lend(org,by,{to,path,until},now=Date.now()) {
  employee(org,to);
  check(to!==by && Number.isSafeInteger(until) && until>now && base(org,by,resource(path),now));
  const grant={id:randomUUID(),by,to,path,until};
  org.grants.push(grant);
  return grant;
}

function list(items,validate) {
  check(Array.isArray(items) && items.length<=200,'Invalid list',400);
  return [...new Set(items.map(validate))];
}
const connections=items=>list(items ?? [],x=>text(x,180));

export function change(org,action,now=Date.now()) {
  const {kind}=action;
  if(kind==='role') {
    const id=key(action.id);
    const parent=id==='company'?undefined:key(action.parent);
    for(let current=parent;current;) {
      check(current!==id,'Role cycle',400);
      current=check(org.roles.find(r=>r.id===current),'Unknown parent',400).parent;
    }
    const role={id,parent,name:text(action.name),channels:connections(action.channels)};
    org.roles=[...org.roles.filter(r=>r.id!==id),role];
  } else if(kind==='employee') {
    const id=key(action.id),login=text(action.login,254);
    const devices=list(action.devices,x=>text(x));
    const roles=list(action.roles,x=>check(org.roles.find(r=>r.id===x),'Unknown role',400).id);
    check(roles.length && devices.length,'Roles and devices required',400);
    check(!org.employees.some(p=>p.id!==id && (p.login===login || p.devices.some(d=>devices.includes(d)))),
      'Identity already assigned',409);
    const person={id,name:text(action.name),login,devices,roles,active:action.active!==false,channels:connections(action.channels)};
    check(id!==org.admin || person.active,'Cannot deactivate administrator',409);
    org.employees=[...org.employees.filter(p=>p.id!==id),person];
  } else if(kind==='rule' || kind==='exception') {
    const {role,to,level,until}=action,path=resource(action.path);
    check([0,1,2].includes(level),'Expected 0, 1 or 2',400);
    if(kind==='rule') {
      check(org.roles.some(r=>r.id===role),'Unknown role',400);
      org.rules=org.rules.filter(r=>r.role!==role || r.path!==path);
      org.rules.push({role,path,level});
    } else {
      employee(org,to);
      check(level>0 && Number.isSafeInteger(until) && until>now,'Expiry required',400);
      org.exceptions.push({id:randomUUID(),to,level,until,path});
    }
  } else if(kind==='company') org.instructions=text(action.instructions,12000);
  else if(kind==='revoke') {
    for(const field of ['grants','exceptions']) org[field]=org[field].filter(g=>g.id!==action.id);
  } else throw new Refusal('Unsupported policy change',400);
  org.grants=org.grants.filter(g=>g.until>now && org.employees.some(p=>p.id===g.by && p.active)
    && org.employees.some(p=>p.id===g.to && p.active) && base(org,g.by,g.path,now)>0);
  org.version++;
}

export function authorize(org,identity,as) {
  const actor=identify(org,identity);
  if(as && as!==actor) check(actor===org.admin);
  const user=employee(org,as || actor);
  return {actor,id:user.id,admin:actor===org.admin && actor===user.id};
}
