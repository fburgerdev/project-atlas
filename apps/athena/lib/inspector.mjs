const routes = [
  ['health','atlas','GET','/api/health','Check Athena availability','Atlas checks readiness and receives the workflow identity.'],
  ['dashboard','client','GET','/api/dashboard','Read GTD dashboard','The dashboard reads the canonical Athena tree and local instructions.'],
  ['refresh','client','POST','/api/dashboard/refresh','Refresh GTD and evidence','Refresh joins the scheduled Echo reconciliation before reading the tree.'],
  ['review-mail','hestia','POST','/api/mail/review','Review professional messages','Join the owner check and report source availability. Hestia reads mail with its own grant.'],
  ['work','hestia','GET','/api/waiting/work','Collect waiting work','Hestia presents pending questions.'],
  ['receipt','hestia','POST','/api/waiting/applied','Acknowledge a legacy waiting decision','Legacy waiting services accept matching receipts. The GTD owner returns a conflict.'],
  ['instruction','hestia','POST','/api/instructions','Apply project instruction','Check the saved Hestia turn against prior decisions before creating a project.'],
  ['actions','hestia','GET','/api/next-actions','List sleeping actions','Return available next actions.'],
  ['wake-action','hestia','POST','/api/next-actions/wake','Wake an action','Associate an active action with its Hestia thread.'],
  ['defer-action','hestia','POST','/api/next-actions/defer','Defer a thread','Place a confirmed next action into the tree.'],
  ['echo-wake','atlas','POST','/api/echo/wake','Acknowledge Echo notification','Athena checks Echo on its own schedule or on dashboard refresh. This response only acknowledges the notification.'],
  ['read-work','chronos','GET','/api/calendar','Read work events','Read only productivity entries and the owner revision.'],
  ['save-work','chronos','POST','/api/calendar','Store work events','Compare the calendar revision before replacing linked entries.'],
  ['classify','chronos','POST','/api/calendar/classify','Assess event ownership','Suggest cause, area or project links without modifying events.'],
  ['workflows','chronos','GET','/api/trees','List workflows','Chronos enumerates workflows before reading their trees.'],
  ['tree','chronos','GET','/api/trees/:workflow','Read a workflow tree','Chronos reads ordered nodes with their definition and revision.'],
  ['command','client','POST','/api/trees/:workflow','Apply a workflow command','A local client submits a revisioned command. Athena checks transitions before saving.'],
];
const reads = [
  ['discover','atlas','/api/discovery/:name','Locate peer service','Resolve the current service address through Atlas.'],
  ['hermes-changes','hermes','/api/mail/changes','Read inbox changes','Consume each authorized provider cursor.'],
  ['hermes-original','hermes','/api/mail/evidence','Read original message','Resolve an exact scoped message for an incoming wait.'],
  ['hermes-waiting','hermes','/api/mail/waiting','Read outgoing requests','Read open outgoing requests for this account.'],
  ['hermes-done','hermes','/api/mail/waiting/:id/done','Acknowledge outgoing request','Confirm the durable decision for this request.'],
  ['boundary','atlas','/api/echo/revision','Read Echo boundary','Record the published boundary before importing the legacy graph.'],
  ['changes','atlas','/api/echo/diff','Read Echo changes','Read a page of changed records between pinned revisions.'],
  ['note','mnemo','/api/note','Read canonical notes','Athena imports the legacy GTD graph at its first published Echo boundary.'],
  ['core-search','atlas','/api/athena/context','Search current Core on the Director','A bootstrap Hub reads up to five relevant snippets for the active Athena handover.'],
  ['search','mnemo','/api/search','Search for context','Athena searches Core for notes relevant to a waiting row.'],
  ['list','mnemo','/api/list','List graph sources','Athena lists area and project notes to assemble the GTD hierarchy.'],
];
export const catalog = {
  app:'athena',
  nodes:Object.entries({athena:'Athena',atlas:'Atlas',hermes:'Hermes',mnemo:'Mnemo',hestia:'Hestia',chronos:'Chronos',client:'Local client',codex:'Codex CLI'}).map(([id,title])=>({id,title})),
  operations:[
    ...routes.map(([id,from,method,route,title,description])=>({id,from,to:'athena',method,route,title,description,
      requestFields:['op','revision','result'],responseFields:['ok','revision','nodes','workflows','requests','resolutions','errors','error'],
      responsePolicy:{ok:'boolean',revision:'number'}})),
    ...reads.map(([id,to,route,title,description])=>({id,from:'athena',to,method:['hermes-done','core-search'].includes(id)?'POST':'GET',route,title,description,
      responseFields:['changes','answers','results','notes','text','url','messages','error']})),
    {id:'assess',from:'athena',to:'codex',method:'CALL',route:'codex exec',title:'Assess evidence',
      description:'Athena checks messages and clarification answers with Codex before saving its assessment.'},
  ],
};
for (const op of catalog.operations) {
  op.inputs = {'core-search':'Short context query',instruction:'Attributed Hestia turn and stable message identity',command:'Workflow name, JSON command and revision',tree:'Workflow name',changes:'from, to and optional page cursor',note:'Note path or link',search:'q, in and limit',list:'Folder prefix',assess:'Evidence and GTD tree context'}[op.id] || 'No parameters.';
  op.access = op.id === 'health' ? 'Service health endpoint.' : op.to === 'athena' ?
    (op.id === 'refresh' || op.id === 'dashboard' ? 'Local dashboard client, same-origin browser requests allowed.' : 'Local service client without Origin or forwarding headers.') :
    ({codex:'Configured local Codex CLI.',chronos:'Read-only Chronos calendar endpoint.',hermes:'Hermes service credentials and the applicable source grant.',mnemo:'Read-only Mnemo service.',atlas:'Atlas discovery endpoint.',hestia:'Configured Hestia host.'}[op.to]);
  if (op.id === 'refresh') op.sequence = [['client','athena','Refresh dashboard'],['athena','atlas','Read Echo changes'],['athena','client','Return refreshed dashboard']];
}
export function incomingId(method,path) {
  const template = /^\/api\/trees\/[a-z0-9-]+$/.test(path) ? '/api/trees/:workflow' : path;
  return routes.find(row=>row[2]===method && row[3]===template)?.[0];
}
export function observedFetch(inspector, fetcher = fetch) {
  return (url,options) => {
    const path = new URL(url).pathname;
    const route = path.includes('/api/discovery/') ? '/api/discovery/:name' : path.slice(path.lastIndexOf('/api/'));
    const operation = reads.find(row=>row[2]===route.replace(/(\/api\/mail\/waiting\/)\w[\w-]*(\/done)$/,'$1:id$2'));
    if (!operation) return fetcher(url,options);
    const payload = {};
    return inspector.outgoing(operation[0],async () => {
      const response = await fetcher(url,options);
      if (!response.ok) return response;
      // Every successful peer read consumes JSON. Parse once on that same path.
      try {
        payload.response = await response.json();
        return {ok:true,status:response.status,json:async()=>payload.response};
      } catch (error) {
        // Discovery handles transport failures separately from malformed replies.
        return {ok:true,status:response.status,json:async()=>{ throw error; }};
      }
    },payload);
  };
}
export function dataChildren(trees,service,parent) {
  const node=(id,title,hasChildren=true)=>({id,title,hasChildren});
  if (parent===null) return [node('trees','Workflow trees'),node('evidence','Decisions and evidence')];
  if (parent==='evidence' || parent.startsWith('evidence/')) return service.evidenceChildren(parent);
  const names=trees.workflows();
  if (parent==='trees') return names.map(name=>node('workflow/'+name,name));
  const [prefix,name,...parts]=parent.split('/');
  const id = parts.length ? parts.join('/') : null;
  if(prefix!=='workflow' || !names.includes(name)) return [];
  const {nodes}=trees.read(name);
  const parents = new Set(nodes.map(n=>n.parent));
  return nodes.filter(n=>n.parent===(id??null)).map(n=>node('workflow/'+name+'/'+n.id,
    n.title+' ('+n.type+', '+n.state+')',parents.has(n.id)));
}
