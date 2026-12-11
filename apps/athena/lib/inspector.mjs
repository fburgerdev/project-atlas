const routes = [
  ['health','atlas','GET','/api/health','Check Athena availability','Atlas checks readiness and receives the workflow identity.'],
  ['dashboard','client','GET','/api/dashboard','Read GTD dashboard','The dashboard loads the Mnemo graph and adds local instructions and connection results.'],
  ['refresh','client','POST','/api/dashboard/refresh','Refresh GTD and evidence','Refresh joins the scheduled Hermes and Hestia checks before returning the updated graph.'],
  ['work','hestia','GET','/api/waiting/work','Collect waiting work','Hestia requests pending questions and resolutions after Athena reconciles the Mnemo rows.'],
  ['receipt','hestia','POST','/api/waiting/applied','Acknowledge resolution','Hestia reports the outcome after applying a resolution. Athena persists the receipt.'],
  ['workflows','chronos','GET','/api/trees','List workflows','Chronos enumerates workflows before reading their trees.'],
  ['tree','chronos','GET','/api/trees/:workflow','Read a workflow tree','Chronos reads ordered nodes with their definition and revision.'],
  ['command','client','POST','/api/trees/:workflow','Apply a workflow command','A local client submits a revisioned command. Athena checks transitions before saving.'],
];
const reads = [
  ['discovery','atlas','/api/discovery/:name','Locate evidence sources','Athena resolves Hermes and Mnemo before retrieving evidence.'],
  ['changes','hermes','/api/mail/changes','Poll changed messages','The scheduled check requests messages since its saved cursor.'],
  ['original','hermes','/api/mail/evidence','Read original evidence','Athena requests the original message before assessing a potential match.'],
  ['answers','hestia','/api/clarifications/answers','Read clarification answers','Athena checks Hestia for answers and reconsiders pending resolutions.'],
  ['note','mnemo','/api/note','Read canonical notes','Athena retrieves waiting rows, GTD graph inputs and evidence context.'],
  ['search','mnemo','/api/search','Search for context','Athena searches Core for notes relevant to a waiting row.'],
  ['list','mnemo','/api/list','List graph sources','Athena lists area and project notes to assemble the GTD hierarchy.'],
];
export const catalog = {
  app:'athena',
  nodes:Object.entries({athena:'Athena',atlas:'Atlas',mnemo:'Mnemo',hermes:'Hermes',hestia:'Hestia',chronos:'Chronos',client:'Local client',codex:'Codex CLI'}).map(([id,title])=>({id,title})),
  operations:[
    ...routes.map(([id,from,method,route,title,description])=>({id,from,to:'athena',method,route,title,description,
      requestFields:['op','revision','result'],responseFields:['ok','revision','nodes','workflows','requests','resolutions','errors','error'],
      responsePolicy:{ok:'boolean',revision:'number'}})),
    ...reads.map(([id,to,route,title,description])=>({id,from:'athena',to,method:'GET',route,title,description,
      responseFields:['changes','answers','results','notes','text','url','messages','error']})),
    {id:'assess',from:'athena',to:'codex',method:'CALL',route:'codex exec',title:'Assess evidence',
      description:'Athena checks messages and clarification answers with Codex before saving its assessment.'},
  ],
};
for (const op of catalog.operations) {
  op.inputs = {command:'Workflow name, JSON command and revision',tree:'Workflow name',receipt:'JSON id and result',changes:'since and gmailSince cursors',original:'Provider and message evidence identifiers',answers:'source=athena',note:'Note path or link',search:'q, in and limit',list:'Folder prefix',discovery:'Service name',assess:'Evidence and waiting-row context'}[op.id] || 'No parameters.';
  op.access = op.id === 'health' ? 'Service health endpoint.' : op.to === 'athena' ?
    (op.id === 'refresh' || op.id === 'dashboard' ? 'Local dashboard client, same-origin browser requests allowed.' : 'Local service client without Origin or forwarding headers.') :
    ({codex:'Configured local Codex CLI.',hermes:'Hermes service credentials and the applicable source grant.',mnemo:'Read-only Mnemo service.',atlas:'Atlas discovery endpoint.',hestia:'Configured Hestia host.'}[op.to]);
  if (op.id === 'refresh') op.sequence = [['client','athena','Refresh dashboard'],['athena','hermes','Poll changed messages'],['athena','hestia','Read clarification answers'],['athena','client','Return refreshed dashboard']];
  if (op.id === 'dashboard') op.sequence = [['client','athena','Request dashboard'],['athena','mnemo','Read GTD graph'],['athena','client','Return graph with local instructions and connection status']];
}
export function incomingId(method,path) {
  const template = /^\/api\/trees\/[a-z0-9-]+$/.test(path) ? '/api/trees/:workflow' : path;
  return routes.find(row=>row[2]===method && row[3]===template)?.[0];
}
export function observedFetch(inspector, fetcher = fetch) {
  return (url,options) => {
    const path = new URL(url).pathname;
    const route = path.includes('/api/discovery/') ? '/api/discovery/:name' : path.slice(path.lastIndexOf('/api/'));
    const operation = reads.find(row=>row[2]===route);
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
  if (parent===null) return [node('trees','Workflow trees'),node('evidence','Waiting evidence')];
  if (parent==='evidence' || parent.startsWith('evidence/')) return service.evidenceChildren(parent);
  const names=trees.workflows();
  if (parent==='trees') return names.map(name=>node('workflow/'+name,name));
  const [prefix,name,id]=parent.split('/');
  if(prefix!=='workflow' || !names.includes(name)) return [];
  const {nodes}=trees.read(name);
  const parents = new Set(nodes.map(n=>n.parent));
  return nodes.filter(n=>n.parent===(id??null)).map(n=>node('workflow/'+name+'/'+n.id,
    n.title+' ('+n.type+', '+n.state+')',parents.has(n.id)));
}
