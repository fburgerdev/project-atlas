'use strict';
// The same wait can appear under two explicit project links. The owner still
// has one ID and one resolution. A bare mention is never a placement rule.
function workTree(graph, scope, query, mode, root) {
  const clean = text => String(text || '').replace(/\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g,(_,name,alias)=>alias||name)
    .replace(/\s+/g,' ').trim();
  const el = (tag,style,text) => {
    const node = document.createElement(tag);
    if (style) node.className = style;
    if (text) node.textContent = text;
    return node;
  };
  const open = new Set([...root.querySelectorAll('details[open]')].map(e=>e.dataset.key));
  const closed = new Set([...root.querySelectorAll('details:not([open])')].map(e=>e.dataset.key));
  const focus = root.contains(document.activeElement) && document.activeElement.parentElement.dataset.key;
  const nodes = graph.nodes.filter(n=>!n.archived && !['done','resolved'].includes(n.state));
  const all = new Map(nodes.map(n=>[n.id,n]));
  const projects = nodes.filter(n=>n.type==='project' && n.state!=='someday');
  const areas = nodes.filter(n=>n.type==='area');
  const branches = new Map([...projects,...areas].map(n=>[n.id,[]]));
  const dates = [], independent = [], waiting = [], later = [];
  const matches = n => !query || [n.title,n.caption,n.details?.person,n.details?.trigger,n.details?.waitingOn,n.details?.instruction,n.condition]
    .some(field=>field && clean(field).toLowerCase().includes(query));
  const linkIds = new Map(graph.review?.waits.map(w=>[w.id,w.projects]) || []);
  for (const n of nodes) {
    if (n.state==='someday') { later.push(n); continue; }
    if (n.type==='waiting-for') {
      const explicit = all.get(n.parent)?.type==='project' && branches.has(n.parent);
      const parents = explicit ? [n.parent] : (linkIds.get(n.id)||[]).filter(key=>branches.has(key));
      if (!parents.length) waiting.push(n);
      for (const id of parents) branches.get(id).push(n);
    } else if (n.type==='next-action') {
      (branches.get(n.parent)||independent).push(n);
    } else if (n.type==='calendar') {
      dates.push(n);
      const parent = all.get(n.parent);
      branches.get(branches.has(n.parent) ? n.parent : parent?.parent)?.push(n);
    }
  }
  const fragment = document.createDocumentFragment();
  function disclosure(key,style,expanded) {
    const panel = el('details',style);
    panel.dataset.key = key;
    panel.open = query ? expanded : open.has(key) || (expanded && !closed.has(key));
    panel.append(el('summary'));
    return panel;
  }
  function leaf(n,group) {
    const panel = disclosure(JSON.stringify([group,n.id]),'work-item',false);
    const d = n.details || {};
    const w = waits.get(n.id);
    const title = n.caption || n.title;
    const label = n.type==='calendar' ? n.state : n.state==='someday' ? 'Someday' :
      n.type==='waiting-for' ? w?.trigger ? 'Trigger' : 'Waiting' : 'Next';
    panel.dataset.type = n.type;
    const summary = panel.firstChild;
    summary.append(el('span','work-kind',label),el('span','work-title',title));
    if (d.due) summary.append(el('time','',d.due));
    if (w?.day) summary.append(el('time',w.past?'past':'',w.day));
    const details = el('dl');
    function field(key,value) {
      if (!value) return;
      details.append(el('dt',null,key),el('dd',null,clean(value)));
    }
    if (n.type==='waiting-for') {
      field('Who',d.person);
      field('Waiting for',d.waitingOn);
      field('Action',d.item || d.fields?.item);
      field('Trigger',d.trigger);
      field('Follow up',d.chaseBy);
      field('References',w?.projects.map(id=>all.get(id)?.title).filter(Boolean).join(' · '));
    }
    if (d.instruction || title!==n.title || !details.childNodes.length) field('Details',d.instruction || n.title);
    field('Condition',n.condition);
    field('Filed under',all.get(n.parent)?.title || d.section);
    field('Mnemo',d.path);
    panel.append(details);
    return panel;
  }
  const show = n => (!filters[scope] || filters[scope][1](n));
  function group(key,title,items,expanded=true) {
    if (!items.length) return;
    const panel = disclosure(key,'work-area',expanded);
    panel.firstChild.append(el('span',null,title),el('small',null,String(items.length)));
    panel.append(...items);
    fragment.append(panel);
  }
  function project(p,matchArea) {
    const hasMatch = matchArea || matches(p);
    const children = branches.get(p.id).filter(n=> (show(n) || scope==='paused') && (hasMatch || matches(n)));
    if (scope==='paused' && p.state!=='paused') return;
    if (!children.length && (!hasMatch || (filters[scope] && scope!=='paused'))) return;
    const panel = disclosure('project/'+p.id,'work-project',p.state==='active' || !!filters[scope] || !!query);
    const actions = children.filter(n=>n.type==='next-action');
    const pending = children.filter(n=>n.type==='waiting-for');
    const events = children.filter(n=>n.type==='calendar');
    const status = [p.state==='paused' && 'Paused',actions.length && actions.length+' next',pending.length && pending.length+' waiting',events.length && events.length+' dates'].filter(Boolean).join(' · ');
    panel.firstChild.append(el('span',null,p.title),el('small',p.state,status));
    if (p.condition) panel.append(el('p','condition',p.condition));
    else if (p.state==='paused') panel.append(el('p','condition','Return condition missing'));
    for (const n of [...actions,...pending,...events]) panel.append(leaf(n,p.id));
    if (p.details?.path) panel.append(el('small','source-path','Mnemo · '+p.details.path));
    return panel;
  }
  if (mode==='calendar') {
    const grouped = new Map();
    for (const entry of dates.filter(matches).sort((a,b)=>(a.start||'9999').localeCompare(b.start||'9999'))) {
      const day = entry.start?.slice(0,10) || 'Undated';
      if (!grouped.has(day)) grouped.set(day,[]);
      grouped.get(day).push(leaf(entry,day));
    }
    for (const [day,items] of grouped) group(day,day,items);
  } else {
    for (const a of areas) {
      const match = matches(a);
      const rows = projects.filter(p=>p.parent===a.id).map(p=>project(p,match)).filter(Boolean);
      rows.push(...branches.get(a.id).filter(n=>show(n) && (match || matches(n))).map(n=>leaf(n,a.id)));
      if (!rows.length && match && !filters[scope]) rows.push(el('p','condition','No current projects or actions'));
      group('area/'+a.id,a.title,rows);
    }
    group('other','Standalone projects',projects.filter(p=>!branches.has(p.parent)).map(p=>project(p,false)).filter(Boolean));
    group('loose','Standalone actions',independent.filter(n=>show(n) && matches(n)).map(n=>leaf(n,'actions')));
    group('waiting','Waiting without a project',waiting.filter(n=>show(n) && matches(n)).map(n=>leaf(n,'waiting')),!!filters[scope] || !!query);
    group('later','Someday',later.filter(n=>show(n) && matches(n)).map(n=>leaf(n,'later')),scope==='someday'||!!query);
  }
  if (!fragment.childNodes.length) fragment.append(el('p','condition','No matching items'));
  root.replaceChildren(fragment);
  if (focus) [...root.querySelectorAll('details')].find(e=>e.dataset.key===focus)?.firstChild.focus({preventScroll:true});
}
