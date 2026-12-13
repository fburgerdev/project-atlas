import { createHash } from 'node:crypto';

const incoming = [
  ['health','atlas','GET','/api/health','Check availability','Atlas checks whether Chronos is running.'],
  ['events','hestia','GET','/api/events','List events','Hestia requests commitments in a time window and receives matching events.'],
  ['entries','hestia','GET','/api/entries','Browse entries','Chronos projects calendar rows and applies date and hierarchy filters.'],
  ['entry','calendar','GET','/api/entries/:id','Read one entry','The calendar reader selects an entry and receives its details.'],
  ['status','calendar','GET','/api/status','Read sync state','The reader checks source health, pending changes and conflicts.'],
  ['lookups','calendar','GET','/api/lookups','Read filters','The reader loads the available Athena and Hermes hierarchy nodes.'],
  ['projects','calendar','GET','/api/projects','Read projects','Chronos parses the project index and returns the available projects.'],
  ['feed','calendar','GET','/calendar.ics','Subscribe to calendar','Chronos serializes scheduled entries into the iCalendar feed.'],
  ['assign','calendar','POST','/api/view/assign','Decide ownership','Apply the chosen destination to reviewed events.'],
  ['view-refresh','calendar','POST','/api/view/refresh','Refresh from the calendar','An origin-checked request starts a shared synchronization job.'],
  ['refresh','hestia','POST','/api/refresh','Refresh sources','A trusted caller requests reconciliation and receives the sync result.'],
  ['assign-batch','hestia','POST','/api/assign','Assign reviewed dates','Hestia sends selected calendar review keys and one destination.'],
  ['mutate','hestia','POST','/api/mutate','File calendar changes','Hestia submits a change. Chronos applies it or reports a queued change or conflict.'],
  ['conflicts','hestia','GET','/api/conflicts','Inspect conflicts','Hestia reads pending conflicts before submitting a resolution.'],
];
const outgoing = [
  ['discover','atlas','GET','/api/discovery','Discover sources','Chronos resolves Athena and Hermes before refreshing filter choices.'],
  ['read-work','athena','GET','/api/calendar','Load work events','Verify the confirmed revision before combining calendars.'],
  ['save-work','athena','POST','/api/calendar','Commit work events','Replace work events at the expected revision.'],
  ['classify','athena','POST','/api/calendar/classify','Review event ownership','Ask Athena about uncertain project links.'],
  ['trees','athena','GET','/api/trees','List workflows','Chronos requests workflow names before reading each tree.'],
  ['tree','athena','GET','/api/trees/:workflow','Read workflow','Chronos reads project nodes to classify calendar rows.'],
  ['people','agora','GET','/api/hierarchy','Read hierarchy','Chronos matches participants against people and groups.'],
  ['contacts','hermes','GET','/api/hierarchy','Read contacts','Chronos matches participants against Hermes contacts.'],
  ['renew','google','POST','/token','Renew Google sign-in','Chronos renews the access token before making calendar requests.'],
  ...[['create','POST',false],['update','PATCH',true],['delete','DELETE',true]].map(
    ([id,method,item]) => [id,'google',method,'/calendar/v3/calendars/primary/events'+(item?'/:id':''),id[0].toUpperCase()+id.slice(1)+' Google events',
      'During reconciliation Chronos asks Google Calendar to '+id+' '+(item?'a specific event.':'events.')]),
];
const operations = (rows,inbound) => rows.map(([id,peer,method,route,title,description]) => ({
  id,from:inbound?peer:'chronos',to:inbound?'chronos':peer,method,route,title,description,
  requestFields:['op','changes'],responseFields:['entries','entry','events','ok','projects','pending','conflicts','queued','error','sources']
}));
export const catalog = {app:'chronos',nodes:Object.entries({chronos:'Chronos',atlas:'Atlas',calendar:'Calendar readers',google:'Google',hestia:'Hestia',athena:'Athena',agora:'Agora',hermes:'Hermes'}).map(([id,title])=>({id,title})),
  operations:[...operations(incoming,true),...operations(outgoing,false)]};
for (const op of catalog.operations) {
  op.inputs = {'assign-batch':'Review keys and an Athena target or null',events:'from and to timestamps, optional query and max',entries:'Optional from, to, chase, athena and agora filters',entry:'Chronos entry ID',feed:'Optional chase flag',mutate:'JSON calendar mutation',tree:'Workflow name',renew:'OAuth client and refresh grant',list:'Calendar list query and page cursor',read:'Google event ID',create:'Google event JSON',update:'Google event ID and JSON changes',delete:'Google event ID'}[op.id] || 'No parameters.';
  op.access = ['refresh','mutate','conflicts','assign-batch'].includes(op.id) ? 'Trusted service bearer credential.' :
    ['view-refresh','assign'].includes(op.id) ? 'Trusted Chronos UI origin.' :
    op.to === 'google' ? (op.id === 'renew' ? 'Configured Google OAuth credentials.' : 'Authorized Google Calendar account.') :
    op.to === 'hermes' || op.to === 'agora' || op.to === 'athena' ? 'Local service request.' : 'Read access to the service.';
  if (op.id === 'discover') op.sequence = [['chronos','atlas','Discover enabled sources'],['atlas','chronos','Return service locations'],['chronos','athena','Read available workflows when enabled'],['chronos','hermes','Read contacts when enabled']];
  if (op.id === 'refresh' || op.id === 'view-refresh') op.sequence = [[op.from,'chronos','Request refresh'],['chronos','atlas','Refresh available hierarchy sources'],['chronos','chronos','Reconcile and persist the source snapshot'],['chronos',op.from,'Return refresh outcome']];
}
export function incomingOperation(method, pathname) {
  const route = /^\/api\/entries\/[^/]+$/.test(pathname)?'/api/entries/:id':pathname;
  return catalog.operations.find(op=>op.to==='chronos' && op.method===method && op.route===route)?.id;
}
const node = (id,title,hasChildren=false)=>({id,title,hasChildren});
const entryId = row => 'entry-'+createHash('sha256').update(row.id).digest('hex');
const dateOf = row => row.start ? row.start.slice(0,10) : row.when || 'Unscheduled';
export async function children(service,parent) {
  if (parent==null) return [node('dates','Dates',true),node('entries','Entries',true),node('sync','Sync state',true)];
  if (parent==='sync') {
    const s = await service.status();
    return [node('pending','Pending changes · '+s.pending),node('conflicts','Conflicts · '+s.conflicts),
      ...Object.entries(s.sources).map(([id,v])=>node('source-'+id,id+' · '+(v.error?'Unavailable':v.enabled?'Enabled':'Disabled')))];
  }
  const rows = await service.entries(true);
  if (parent==='dates') return [...new Set(rows.map(dateOf))].sort().map(d=>node('date-'+d,d,true));
  if (parent==='entries' || parent.startsWith('date-')) return rows.filter(r=>parent==='entries'||parent==='date-'+dateOf(r)).map(r=>node(entryId(r),r.title,true));
  const row=rows.find(r=>entryId(r)===parent);
  return row?['kind','start','end','when','project','location','notes'].filter(k=>row[k]).map(k=>node(parent+'-'+k,k+' · '+row[k])):[];
}
