import {reader} from './echo-sources/io.mjs';
import {guideEntry} from '../../agent-guide.mjs';

// Keep the source namespace while resolving old links. Only the emitted
// paths and the final relative links use the new names.
export function publishedPath(name) {
  if (name==='Core/Calendar.md') return 'Productivity/Calendar/Upcoming.md';
  if (name==='Echo/records' || name.startsWith('Echo/records/')) return name.replace('Echo/records','System/Records');
  const [first,...rest]=name.split('/');
  const roots=new Map([['Core','Knowledge'],['Work','Productivity'],['Agent','Workspace'],['AppGuides','Agent'],
    ['Contacts','Communication/Contacts'],['Messages','Communication/Messages'],
    ['Archive','Knowledge/Archive'],['Echo','System']]);
  return [roots.get(first) || first,...rest].join('/');
}

async function* guideFiles(io,dir,prefix='') {
  for (const name of await io.names(dir)) {
    if (name.startsWith('.') || !/\.md$/i.test(name)) continue;
    const text=await io.text(dir+'/'+name);
    if (text!==null) yield [prefix+name,text];
  }
  for (const name of await io.names(dir,true)) {
    if (!name.startsWith('.')) yield* guideFiles(io,dir+'/'+name,prefix+name+'/');
  }
}

const berlin=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'});
const day=/^\d{4}-\d{2}-\d{2}$/;
export function upcoming(row,now) {
  if (row.id.startsWith('chase-') || ['chase','waiting-for','wait'].includes(row.eventKind)) return false;
  const end=row.end || row.start;
  if (!end) return false;
  if (day.test(end)) return row.end ? end>berlin.format(now) : end>=berlin.format(now);
  return Date.parse(end)>now;
}

export async function assembleSnapshot(dataRoot,projection,now=Date.now()) {
  const io=reader(dataRoot);
  const {proxyTree,proxyRecord}=await import('../../ktesios/catalogue.mjs');
  for await(const file of proxyTree(io,'apps/ktesios/Files')){
    if(proxyRecord(file.content))projection.files.push({path:file.path.slice('apps/ktesios/'.length),content:file.content,ktesios:true});
  }
  const guides=new Map();
  for (const app of await io.names('apps',true)) {
    if (!/^[a-z][a-z0-9-]*$/.test(app)) continue;
    const title=app==='deadalus' ? 'Daedalus' : app[0].toUpperCase()+app.slice(1);
    const folder='apps/'+app;
    // Mnemo's Agent directory is already part of the vault walk.
    if (app!=='mnemo') {
      for await (const [file,content] of guideFiles(io,folder+'/Agent')) guides.set(title+'/'+file,content);
    }
    if (await io.text(folder+'/'+guideEntry)===null) {
      const legacy=await io.text(folder+'/AGENT.md');
      if (legacy) guides.set(title+'/AGENT.md',legacy);
    }
  }
  for (const tree of await io.names('apps/athena/trees',true)) {
    const guide=await io.text('apps/athena/trees/'+tree+'/AGENT.md');
    const file='Athena/Trees/'+tree+'/AGENT.md';
    if (guide && !guides.has(file)) guides.set(file,guide);
  }
  projection.guides=guides;
  projection.thematic=true;
  const events=[];
  if (projection.ownerRecords.some(row=>row.kind==='calendar-entry' && row.recurrence)) {
    const {instances}=await import('../../chronos/lib/series.mjs');
    projection.ownerRecords=projection.ownerRecords.flatMap(row=>{
      if(row.kind!=='calendar-entry' || !row.recurrence) return [row];
      const next=instances(row,now).future[0];
      return next?[{...row,...next}]:[];
    });
  }
  projection.ownerRecords=projection.ownerRecords.filter(row=>{
    if (row.kind!=='calendar-entry') return true;
    if (!upcoming(row,now)) return false;
    events.push(row);
    return true;
  });
  events.sort((a,b)=>Date.parse(a.start)-Date.parse(b.start) || a.id.localeCompare(b.id));
  const calendar=events.map(e=>['## '+e.title,[e.start,e.end].filter(Boolean).join(' – '),
    e.eventKind,e.recurrence && 'Repeats '+e.recurrence.frequency+' every '+e.recurrence.interval+' interval(s)',e.description].filter(Boolean).join('\n\n'));
  projection.files=projection.files.filter(f=>!['Core/Calendar.md','Core/Athena/Calendar.md'].includes(f.path));
  projection.files.push({path:'Core/Calendar.md',content:['# Upcoming and ongoing',...calendar].join('\n\n')+'\n'});
}
