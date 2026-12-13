// Findings are projections over one saved tree. They never create tasks, send
// chases or reinterpret an imported Markdown heading as an ownership decision.
export function followUpDay(raw) {
  if (typeof raw !== 'string') return;
  const match = raw.trim().match(/^(?:(\d{2})-(\d{2})-(\d{4})|(\d{4}-\d{2}-\d{2}))(?:\\?\*|\s+\([^()]*\))?$/);
  if (!match) return;
  const day = match[4] || [match[3],match[2],match[1]].join('-');
  const date = new Date(day+'T00:00:00Z');
  if (Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === day) return day;
}

const normalize = value => value.trim().replace(/\.md$/i,'').normalize('NFC').toLowerCase();
const live = n => !n.archived && !['done','resolved','someday'].includes(n.state);

function projectLinks(nodes) {
  const aliases = new Map();
  for (const n of nodes) {
    if (!n.details?.path && !['area','project'].includes(n.type)) continue;
    const path = typeof n.details?.path === 'string' ? n.details.path : undefined;
    for (const label of [n.title,path,path?.split('/').pop()]) {
      if (typeof label !== 'string' || !label) continue;
      const key = normalize(label);
      if (!aliases.has(key)) aliases.set(key,new Set());
      aliases.get(key).add(n);
    }
  }
  return n => {
    const targets = new Set();
    const d = n.details || {};
    const text = [d.waitingOn,d.item,d.fields?.item,d.trigger].filter(Boolean).join(' ');
    for (const [,link] of text.matchAll(/\[\[([^#|\]]+)(?:[#|][^\]]*)?\]\]/g)) {
      for (const candidate of aliases.get(normalize(link)) || [])
        if (candidate.type === 'project') targets.add(candidate.id);
    }
    return [...targets];
  };
}

export function reviewGtd({nodes,revision,definition}, today) {
  const byId = new Map(nodes.map(n=>[n.id,n]));
  const actions = new Set(nodes.filter(n=>n.type==='next-action' && n.state==='active' && !n.archived).map(n=>n.parent));
  const links = projectLinks(nodes);
  const seen = new Set();
  const issues = {duplicateId:[],missingParent:[],invalidParent:[],cycle:[],missingCondition:[],
    activeWithoutAction:[],blockedResume:[],incompleteWait:[],unreadableDate:[]};
  const parentsChecked = new Set();
  const waits = [], types = {};
  let currentRoots = 0;
  for (const n of nodes) {
    const {id,parent,state,type} = n;
    if (seen.has(id)) issues.duplicateId.push(id);
    seen.add(id);
    if (parent!=null && !byId.has(parent)) issues.missingParent.push(id);
    else if (definition && !definition.types[type]?.parents.includes(byId.get(parent)?.type ?? null))
      issues.invalidParent.push(id);
    const visited = new Set();
    for (let item=n; item && !parentsChecked.has(item.id); item=byId.get(item.parent)) {
      if (visited.has(item.id)) { issues.cycle.push(item.id); break; }
      visited.add(item.id);
    }
    for (const key of visited) parentsChecked.add(key);
    if (n.archived) continue;
    const key = type+' / '+state;
    types[key] = (types[key] || 0)+1;
    if (live(n) && parent==null) currentRoots++;
    if (definition?.types[type]?.requiresCondition?.includes(state) && (typeof n.condition!=='string' || !n.condition.trim()))
      issues.missingCondition.push(id);
    if (type==='project' && state==='active' && !actions.has(id)) issues.activeWithoutAction.push(id);
    if (type==='project' && state==='paused' && n.pausedForAction && actions.has(id)) issues.blockedResume.push(id);
    if (type!=='waiting-for' || state!=='waiting') continue;
    const d = n.details || {};
    const trigger = !!(d.trigger || d.fields?.trigger || /trigger/i.test(d.group));
    if (trigger ? !(d.trigger || d.fields?.trigger) :
        !(d.person || d.fields?.person) || !(d.waitingOn || d.fields?.['waiting on'])) issues.incompleteWait.push(id);
    const day = trigger ? undefined : followUpDay(d.chaseBy);
    if (!trigger && d.chaseBy && !day) issues.unreadableDate.push(id);
    waits.push({id,trigger,day,past:!!day && day<today,projects:links(n)});
  }
  return {revision,total:nodes.length,currentRoots,types,issues,waits};
}

// Resolve only explicit wiki links on imported waits, once. Record the
// assignments in the same revision so a later manual unlink stays unlinked.
export function organizeImportedWaits(tree,definition) {
  if (tree.waitLinkImport || !definition.types['waiting-for']?.parents.includes('project')) return false;
  const byId=new Map(tree.nodes.map(n=>[n.id,n]));
  const candidates=tree.nodes.filter(n=>n.type==='waiting-for' && n.details?.path &&
    !n.archived && n.state==='waiting' && n.parent==null);
  if (!candidates.length) return false;
  const links=projectLinks(tree.nodes);
  const moved=[];
  for (const wait of candidates) {
    const ids=links(wait);
    if (ids.length!==1 || !live(byId.get(ids[0])) || ['completed','cancelled'].includes(byId.get(ids[0]).state)) continue;
    wait.parent=ids[0];
    moved.push({id:wait.id,project:wait.parent});
  }
  tree.waitLinkImport={revision:tree.revision,moved};
  return true;
}

// The saved order is independent of the order in which the graph was imported.
export function areaRanks(nodes) {
  const order=nodes.find(n=>n.type==='horizon-30000')?.details?.order || [];
  const ranked=order.map(line=>normalize(line.match(/\[\[([^|#\]]+)/)?.[1]?.split('/').pop() || ''));
  const ranks=new Map();
  for (const n of nodes.filter(n=>n.type==='area')) {
    const labels=[n.title,n.details?.path?.split('/').pop()].filter(Boolean).map(normalize);
    const rank=ranked.findIndex(label=>label && labels.includes(label));
    if(rank>=0) ranks.set(n.id,rank);
  }
  return ranks;
}
