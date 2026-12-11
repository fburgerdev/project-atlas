import { historyOf } from './lib/history.mjs';

const operations = [];
function operation(id, from, to, method, route, title, description, responseFields) {
  const requestFields = {
    search:['q','in','limit'], note:['path','link'], backlinks:['path','link'], context:['project','except'],
    list:['prefix'], history:['path'], version:['path','sha'], file:['path'], settings:['intervalMinutes']
  }[route.split('/').pop()] || [];
  operations.push({id,from,to,method,route,title,description,requestFields,responseFields:[...responseFields,'error']});
}
for (const [name, caller, title, description, fields] of [
  ['health','atlas','Check availability','Atlas checks Mnemo and receives counts for each indexed vault layer.',['ok','notes','layers']],
  ['search','athena','Search notes','Athena sends search terms and optional layer and result limits. Mnemo ranks matching notes.',['results']],
  ['note','athena','Read a note','Athena supplies a path or wiki link. Mnemo resolves it and returns the note and its links.',['text','fields','links']],
  ['backlinks','hestia','Find backlinks','Mnemo resolves a path or link and finds notes that reference it.',['backlinks']],
  ['context','hestia','Read project context','A project name selects its note, area and latest thread. The caller can exclude a thread.',['note','area','lastThread']],
  ['list','hestia','List notes','A folder prefix selects indexed note paths and titles.',['notes']],
  ['history','hestia','List note revisions','Mnemo resolves the note path and reads its Git commit history.',['commits']],
  ['version','hestia','Read a revision','Mnemo reads the supplied path at a specified commit.',['text']],
]) {
  for (const method of ['GET','HEAD']) operation(name + (method === 'HEAD' ? '-head' : ''), caller,'mnemo',method,'/api/'+name,title,description,fields);
}
for (const [name,method,title,fields] of [
  ['tree','GET','List published files',['files']], ['file','GET','Read published file',['text']],
  ['status','GET','Check update status',['running']], ['update','POST','Request publication',['running']],
  ['settings','GET','Read refresh settings',['intervalMinutes']], ['settings','PUT','Change refresh interval',['intervalMinutes']],
]) {
  const id = 'echo-'+name+'-'+method.toLowerCase(), route='/api/echo/'+name;
  operation(id,'viewer','mnemo',method,route,title,'The Echo viewer requests this operation from Mnemo.',fields);
  operation('forward-'+id,'mnemo','atlas',method,route,title,'Mnemo forwards the request to Atlas and relays its response to the viewer.',fields);
}
export const catalog = {app:'mnemo',nodes:['mnemo','atlas','athena','hestia','viewer'].map(id=>({id,title:id==='viewer'?'Echo viewer':id[0].toUpperCase()+id.slice(1)})),operations};

for (const op of operations) {
  op.inputs = op.method === 'GET' && op.route.endsWith('/settings') ? 'No parameters.' : op.requestFields.join(', ') || 'No parameters.';
  op.access = op.route.startsWith('/api/echo/') ? 'Echo access through Mnemo; supplied browser Origin must match Host.' : 'Read-only vault API on the Mnemo service.';
  if (op.from === 'viewer') op.sequence = [['viewer','mnemo',op.title],['mnemo','atlas','Forward Echo request'],['atlas','mnemo','Return JSON'],['mnemo','viewer','Relay response']];
}
export async function children(vault,parent) {
  if (!vault) throw Error('Vault unavailable');
  const node = (id,title,hasChildren=false)=>({id,title,hasChildren});
  if (parent?.startsWith('search:')) return vault.search(parent.slice(7),{limit:50}).map(n=>node('note:'+n.path,n.path,true));
  const split = parent?.indexOf(':') ?? -1;
  const kind = parent?.slice(0,split), rel = parent?.slice(split+1) || '';
  if (parent && !['folder','note','history'].includes(kind)) return [];
  const notes = vault.list(rel);
  if (kind === 'note' || kind === 'history') {
    if (!notes.some(n=>n.path===rel)) return [];
    if (kind==='history') return (await historyOf(vault.root,rel)).map(c=>node(c.sha,c.date+' · '+c.subject));
    return [node('history:'+rel,'Revision history',true),node('content:'+rel,vault.note(rel).text)];
  }
  const entries = new Map();
  for (const note of notes) {
    const [name,...rest] = note.path.slice(rel ? rel.length+1 : 0).split('/');
    const path = rel ? rel+'/'+name : name;
    entries.set(name,node((rest.length?'folder:':'note:')+path,name,true));
  }
  return [...entries.values()];
}
