import {hash} from './calendar.mjs';

export const version = rows => hash(JSON.stringify(rows));
export const emptyVersion=version([]);
export function calendarPeer(atlas,request) {
  return async (op,body)=>{
    const discovery=await request('discover',new URL('/api/discovery',atlas),{redirect:'error',signal:AbortSignal.timeout(5000)});
    const base=discovery.ok && (await discovery.json()).apps?.athena;
    if (!base) throw Error('Athena calendar is unavailable');
    if (!['http:','https:'].includes(new URL(base).protocol)) throw Error('Invalid Athena service URL');
    const url=new URL(op==='classify'?'api/calendar/classify':'api/calendar',base.replace(/\/?$/,'/'));
    const res=await request(op,url,{method:body?'POST':'GET',headers:{'X-Atlas-Client':'chronos',...(body&&{'Content-Type':'application/json'})},
      body:body && JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(op==='classify'?130000:10000)});
    if (!res.ok) throw Error('Athena calendar returned HTTP '+res.status);
    return res.json();
  };
}

const key = value => String(value||'').replace(/^\[\[|\]\]$/g,'').split('|')[0].normalize('NFC').trim().toLowerCase();
export function routeEvents(entries,nodes,choices=[]) {
  const candidates=nodes.filter(n=>!n.archived && ['cause','area','project'].includes(n.type));
  const result=[];
  for (const e of entries) {
    if (e.assignments?.athena || e.ownership) continue;
    const matches=candidates.filter(n=>key(e.project) && key(n.title)===key(e.project));
    const answers=choices.filter(a=>a?.id===e.id);
    const choice=answers.length===1 ? answers[0] : null;
    const target=candidates.find(n=>n.id===choice?.target);
    if (matches.length===1 || (choice?.decision==='work' && target && !matches.length)) {
      e.assignments={...e.assignments,athena:matches[0]?.id || target.id};
      e.ownership=matches.length ? 'project' : 'model';
    } else if (choice?.decision==='private' && !matches.length) e.ownership='private';
    else if (answers.length) {
      e.ownership='review';
      if (target) e.suggestion=target.id;
    } else result.push(e);
  }
  return result;
}
