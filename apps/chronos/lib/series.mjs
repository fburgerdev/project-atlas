import {validDate,addDays} from './model.mjs';

const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'});
const clock=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const local=ms=>day.format(ms)+'T'+clock.format(ms);
const date=e=>e.allDay?e.start:day.format(Date.parse(e.start));

export function rule(e) {
  const r=e.recurrence;
  if(r==null) return;
  const {frequency,interval=1,until,except=[]}=r;
  if(!e.start || !e.end || !['daily','weekly','monthly','yearly'].includes(frequency) ||
    !Number.isInteger(interval) || interval<1 || interval>365 ||
    until!==undefined && (!validDate(until) || until<date(e)) ||
    !Array.isArray(except) || except.length>500 || except.some(s=>!validDate(s)) ||
    Object.keys(r).some(k=>!['frequency','interval','until','except'].includes(k)))
    throw Object.assign(Error('Invalid recurrence or exceptions'),{status:400});
  return {frequency,interval,...(until && {until}),except:[...new Set(except)].sort()};
}

// Convert a Berlin wall time back to an instant, including offset changes.
// A spring-forward gap has no such occurrence.
function instant(wall) {
  const nominal=Date.parse(wall+'Z');
  for(const hours of [2,1]) {
    const ms=nominal-hours*3600000;
    if(local(ms)===wall) return ms;
  }
}
function occurrence(e,stamp) {
  if(e.allDay) return {start:stamp,end:addDays(stamp,(Date.parse(e.end)-Date.parse(e.start))/86400000)};
  const original=Date.parse(e.start);
  const ms=stamp===date(e)?original:instant(stamp+'T'+clock.format(original));
  if(ms!==undefined) return {start:new Date(ms).toISOString(),end:new Date(ms+Date.parse(e.end)-original).toISOString()};
}

export function instances(e,now=Date.now(),limit=1) {
  const r=rule(e);
  if(!r) return {future:[e]};
  const begin=date(e),base=new Date(begin+'T00:00:00Z'),today=day.format(+now);
  const diff=(Date.parse(today)-Date.parse(begin))/86400000;
  const months=(Number(today.slice(0,4))-base.getUTCFullYear())*12+Number(today.slice(5,7))-1-base.getUTCMonth();
  const step=r.interval*({daily:1,weekly:7,monthly:1,yearly:12}[r.frequency]);
  const byMonth=['monthly','yearly'].includes(r.frequency);
  const skip=new Set(r.except),future=[];
  function at(i) {
    const d=new Date(base);
    if(byMonth) d.setUTCMonth(d.getUTCMonth()+step*i);
    else d.setUTCDate(d.getUTCDate()+step*i);
    const stamp=d.toISOString().slice(0,10);
    if(stamp[0]==='+' || r.until && stamp>r.until) return null;
    if(byMonth && d.getUTCDate()!==base.getUTCDate() || skip.has(stamp)) return;
    return occurrence(e,stamp);
  }
  const pos=Math.max(0,Math.floor((byMonth?months:diff)/step));
  const finished=x=>e.allDay?x.end<=today:Date.parse(x.end)<=+now;
  let previous;
  let i=pos;
  if(r.until && r.until<today) {
    const end=new Date(r.until);
    i=Math.max(0,Math.floor((byMonth?(end.getUTCFullYear()-base.getUTCFullYear())*12+end.getUTCMonth()-base.getUTCMonth():(end-base)/86400000)/step));
  }
  for(let j=i;j>=0 && j>=i-2500;j--) {
    const x=at(j);
    if(x && finished(x)) {previous=x; break;}
    if(x) future.unshift(x);
  }
  for(let j=i+1;j<i+2500 && future.length<limit;j++) {
    const x=at(j);
    if(x===null) break;
    if(x && !finished(x)) future.push(x);
  }
  return {previous,future:future.slice(0,limit)};
}
export function googleRule(e) {
  const r=rule(e);
  if(!r) return [];
  const plain=s=>s.replaceAll('-','');
  const end=r.until && (e.allDay?plain(r.until):new Date(instant(r.until+'T23:59:59')).toISOString().replace(/[-:]|\.000/g,''));
  const lines=['RRULE:FREQ='+r.frequency.toUpperCase()+';INTERVAL='+r.interval+(end?';UNTIL='+end:'')];
  if(r.except.length) {
    const time=e.allDay?'':'T'+clock.format(Date.parse(e.start)).replaceAll(':','');
    lines.push((e.allDay?'EXDATE;VALUE=DATE:':'EXDATE;TZID=Europe/Berlin:')+r.except.map(d=>plain(d)+time).join(','));
  }
  return lines;
}
