export const catalog = {
  app: 'agora',
  nodes: [
    {id:'agora',title:'Agora'}, {id:'atlas',title:'Atlas'}, {id:'chronos',title:'Chronos'},
    {id:'operator',title:'Local operator'},
  ],
  operations: [
    {id:'health',from:'atlas',to:'agora',method:'GET',route:'/api/health',title:'Check availability',
      description:'Atlas checks whether Agora is running. The response identifies the service.',responseFields:['ok','app','error'],
      responsePolicy:{ok:'boolean',app:{enum:['agora']}}},
    {id:'hierarchy',from:'chronos',to:'agora',method:'GET',route:'/api/hierarchy',title:'Read people and groups',
      description:'Chronos reads the local hierarchy to match calendar participants to people and groups.',responseFields:['nodes','error']},
    {id:'directory',from:'operator',to:'agora',method:'GET',route:'/api/directory',title:'Browse the directory',
      description:'The local page lists indexed names and group relationships without reading contact notes.',responseFields:['nodes','error']},
  ],
};

for (const op of catalog.operations) {
  op.inputs = 'No parameters.';
  op.access = op.id === 'health' ? 'Service health endpoint.' : 'Local Host with no Origin or forwarding headers.';
  if (op.id === 'hierarchy') op.sequence = [['chronos','agora','Request hierarchy'],['agora','Vault','Read index and contact fields'],['agora','chronos','Return groups and people']];
}
export function dataChildren(nodes,parent) {
  function person(p) { return {id:p.id,title:p.title,hasChildren:true}; }
  if (parent == null) return nodes.filter(n => n.type === 'group' || !n.parentId)
    .map(n => n.type === 'person' ? person(n) : {id:n.id,title:n.title,hasChildren:true});
  const node = nodes.find(n => n.id === parent);
  if (!node) return [];
  if (node.type === 'group') return nodes.filter(n => n.parentIds?.includes(parent)).map(person);
  return [...node.aliases.map(title => 'Alias · ' + title),...node.emails.map(title => 'Email · ' + title)]
    .map((title,i) => ({id:node.id + '-' + i,title,hasChildren:false}));
}
