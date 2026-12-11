const actions = {
  confirm:'Confirm a replacement prerequisite', resume:'Resume a held plan', verify:'Recheck merge evidence',
  answer:'Answer a builder decision', delete:'Delete a pending plan', waive:'Waive a prerequisite', merge:'Release a manual merge',
};
const routes = [
  ['plans','GET','/api/talos/plans','Read the plan inventory'],
  ['policy','POST','/api/talos/policy','Set the merge policy'],
  ...Object.entries(actions).map(([id,title]) => [id,'POST','/api/talos/plans/:id/'+id,title]),
];
export const catalog = {
  app:'talos',nodes:[{id:'talos',title:'Talos'},{id:'atlas',title:'Atlas'},{id:'client',title:'Talos client'},{id:'hestia',title:'Hestia executor'}],
  operations:[
    {id:'health',from:'atlas',to:'talos',method:'GET',route:'/api/health',title:'Check availability',description:'Atlas probes the standalone service. Talos returns its health.'},
    {id:'conversation',from:'client',to:'talos',method:'GET',route:'/conversation',title:'Open source conversation',description:'Talos redirects the browser to the source thread in Hestia.'},
    ...routes.flatMap(([id,method,route,title]) => [
      {id,from:'client',to:'talos',description:'The client asks Talos to '+title.toLowerCase()+'. Talos checks access and forwards the request.'},
      {id:'forward-'+id,from:'talos',to:'hestia',description:'Hestia handles the request to '+title.toLowerCase()+'. Talos returns the executor response.'},
    ].map(op => ({...op,method,route,title,requestFields:['mode','repo','answer'],responseFields:['plans','policy','ok','error']}))),
  ],
};
for (const op of catalog.operations) {
  const action = op.id.replace(/^forward-/,'');
  op.inputs = {conversation:'thread query parameter',policy:'JSON with mode and optional repo',answer:'Plan ID and JSON answer',waive:'Plan ID and predecessor',confirm:'Plan ID and predecessor'}[action] ||
    (op.route.includes(':id') ? 'Plan ID and JSON action body.' : 'No parameters.');
  op.access = op.from === 'talos' ? 'Configured Hestia executor endpoint.' :
    'Private Talos client.' + (op.method === 'POST' ? ' Same-origin JSON request, up to 8192 bytes.' : '');
  if (op.from === 'client' && op.route.startsWith('/api/talos')) op.sequence = [['client','talos',op.title],['talos','hestia','Forward request'],['hestia','talos','Return executor status and result'],['talos','client','Relay response']];
}
export function incomingOperation(method,path) {
  const route = path.replace(/^\/api\/talos\/plans\/[\w-]+\//,'/api/talos/plans/:id/');
  if (path.includes(':')) return;
  return catalog.operations.find(op => op.to === 'talos' && op.method === method && op.route === route)?.id;
}
const node = (id,title,hasChildren=false) => ({id,title,hasChildren});
export async function children(parent,inventory,exchanges) {
  if (parent == null) return [node('repositories','Repositories',true),node('plans','Plans',true),node('requests','Forwarded executor requests',true)];
  if (parent === 'requests') return routes.map(([id,,,title]) => node('requests/'+id,title,true));
  if (parent.startsWith('requests/')) {
    const rows = await exchanges('forward-'+parent.slice(9));
    return rows.map((r,i) => node(parent+'/'+i,new Date(r.at).toISOString()+' · '+r.status+' · '+r.durationMs+' ms'));
  }
  const {plans,policy} = await inventory();
  const repos = [...new Set([...plans.map(p=>p.repo),...Object.keys(policy?.overrides || {})])].sort();
  if (parent === 'repositories') return repos.map(r=>node('repo/'+r,r,true));
  if (parent === 'plans' || parent.startsWith('repo/')) return plans.filter(p=>parent === 'plans' || p.repo===parent.slice(5)).map(p=>node('plan/'+p.id,p.title,true));
  const plan = plans.find(p=>'plan/'+p.id===parent);
  return plan ? ['id','status','step','next','reason'].filter(k=>plan[k]).map(k=>node(parent+'/'+k,k+' · '+plan[k])) : [];
}
