'use strict';
const $ = id => document.getElementById(id);
const view = $('viewport');
const index = new Map(), children = new Map();
let selected = null, matchPage = 0, scale = 1, x = 0, y = 0;
const button = (label, action) => {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = action;
  return b;
};
const kind = n => [n.type, n.state].filter(Boolean).join(' · ');
function pathTo(id) {
  const path = [], seen = new Set();
  while (index.has(id) && !seen.has(id)) {
    seen.add(id);
    const n = index.get(id);
    path.unshift(n);
    id = n.parent;
  }
  return path;
}
function choose(id) {
  selected = id;
  matchPage = 0;
  $('search').value = '';
  search();
  updateTrail();
  const p = points.get(id);
  if (p) { autoFit = false; scale = Math.max(scale, 1); x = view.clientWidth/2 - p.x*scale; y = view.clientHeight/2 - p.y*scale; paint(); }
  else fit();
  view.focus({preventScroll:true});
}
function paginate(el, count, size, offset, change) {
  const pages = Math.ceil(count / size);
  el.replaceChildren();
  if (pages <= 1) return;
  const prev = button('Previous', () => change(offset - 1));
  const next = button('Next', () => change(offset + 1));
  prev.disabled = offset === 0;
  next.disabled = offset + 1 >= pages;
  el.append(prev, document.createTextNode((offset + 1) + ' / ' + pages), next);
}
function search() {
  const query = $('search').value.trim().toLowerCase();
  const el = $('matches');
  el.replaceChildren();
  el.hidden = !query;
  if (!query) return;
  const results = [...index.values()].filter(n => [n.title,n.details?.instruction,n.details?.waitingOn,n.details?.trigger].some(text=>text?.toLowerCase().includes(query)));
  el.append(document.createTextNode(results.length + (results.length === 1 ? ' match' : ' matches')));
  const list = document.createElement('div');
  for (const n of results.slice(matchPage * 8, matchPage * 8 + 8)) {
    const b = button(n.caption || n.title, () => choose(n.id));
    b.title = pathTo(n.id).map(a => a.title).join(' › ');
    b.setAttribute('aria-label', b.title);
    list.append(b);
  }
  const pager = document.createElement('div');
  pager.className = 'pager';
  paginate(pager, results.length, 8, matchPage, i => { matchPage = i; search(); });
  el.append(list, pager);
}
const canvas = $('graph');
const ctx = canvas.getContext('2d');
const points = new Map();
let links = [], heat = 0, frame = 0, held = null, autoFit = true;
const palette = getComputedStyle(document.documentElement);
const color = key => palette.getPropertyValue('--'+key).trim();
const colors = {line:color('faint'),text:color('moon'),hub:color('amber'),branch:color('sea'),paused:color('lilac'),back:color('sunken')};

function outline(item) {
  const list = $('branch-items');
  const parent = item && !children.has(item.id) ? index.get(item.parent) : item;
  const branch = children.get(parent?.id ?? null) || [];
  $('branch').textContent = parent?.title || 'Top level';
  $('branch-count').textContent = branch.length;
  $('empty').hidden = index.size !== 0;
  const previous = list.dataset.parent;
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.node : null;
  list.dataset.parent = parent?.id || '';
  list.replaceChildren(...branch.map(n=>{
    const row = button(n.caption || n.title,()=>{
      choose(n.id);
      const current = list.querySelector('[aria-current=true]') || list.firstElementChild;
      current?.focus({preventScroll:true});
    });
    const meta = document.createElement('small');
    row.dataset.node = n.id;
    const count = children.get(n.id)?.length;
    meta.textContent = kind(n) + (count ? ' · '+count+(count===1?' item':' items') : '');
    row.append(meta);
    if (n.id === selected) row.setAttribute('aria-current','true');
    if (n.state === 'paused') row.className = 'paused';
    else if (count) row.className = 'parent';
    return row;
  }));
  if (previous !== list.dataset.parent) list.scrollTop = 0;
  if (focused) Array.from(list.children).find(row=>row.dataset.node===focused)?.focus({preventScroll:true});
  const current = list.querySelector('[aria-current=true]');
  if (current && (current.offsetTop < list.scrollTop || current.offsetTop+current.offsetHeight > list.scrollTop+list.clientHeight))
    list.scrollTop = current.offsetTop;
}

function updateTrail() {
  const item = index.get(selected);
  const wait = waits.get(item?.id);
  $('selection').textContent = item ? [item.title, kind(item), item.condition,
    wait?.day && 'Follow up '+wait.day, wait?.trigger && item.details?.trigger].filter(Boolean).join(' · ') :
    index.size + ' items in this view';
  const trail = $('trail');
  trail.replaceChildren(button('All branches', () => choose(null)));
  for (const n of pathTo(selected)) trail.append('›', button(n.title, () => choose(n.id)));
  outline(item);
}
function layout() {
  const previous = new Map(points);
  points.clear(); links = [];
  // Allocate each branch an angular sector proportional to its leaf count.
  const weights = new Map();
  function weight(n) {
    const w = Math.max(1,(children.get(n.id)||[]).reduce((sum,c)=>sum+weight(c),0));
    weights.set(n.id,w); return w;
  }
  const roots = children.get(null)||[];
  roots.forEach(weight);
  function seed(group, start, end, depth, parent) {
    const step = (end-start)/group.reduce((sum,n)=>sum+weights.get(n.id),0);
    for (const n of group) {
      const stop = start + step*weights.get(n.id), angle = (start+stop)/2;
      const radius = depth * Math.max(85, Math.sqrt(index.size)*8);
      const old = previous.get(n.id);
      const p = {n,x:old?.x ?? Math.cos(angle)*radius,y:old?.y ?? Math.sin(angle)*radius,vx:0,vy:0,
        hub:children.has(n.id),r:children.has(n.id)?7:4};
      points.set(n.id,p);
      if(parent) links.push([parent,p]);
      seed(children.get(n.id)||[],start,stop,depth+1,p);
      start = stop;
    }
  }
  seed(roots,0,Math.PI*2,1,null);
  updateTrail();
  wake();
}
function physics() {
  const cells = new Map(), reach = 95;
  for (const p of points.values()) {
    const i=Math.floor(p.x/reach), j=Math.floor(p.y/reach);
    for(let u=i-1;u<=i+1;u++) for(let v=j-1;v<=j+1;v++) {
      for(const q of cells.get(u+','+v)||[]) {
        const dx=p.x-q.x || .02, dy=p.y-q.y || .01, d=Math.hypot(dx,dy);
        if(d>=reach) continue;
        const f=Math.min(3, (reach-d)*.09)/d*heat;
        p.vx+=dx*f; p.vy+=dy*f; q.vx-=dx*f; q.vy-=dy*f;
      }
    }
    const key=i+','+j;
    if(!cells.has(key)) cells.set(key,[]);
    cells.get(key).push(p);
  }
  for(const [a,b] of links) {
    const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1;
    const f=(d-(b.hub?110:52))*.035*heat/d;
    a.vx+=dx*f; a.vy+=dy*f; b.vx-=dx*f; b.vy-=dy*f;
  }
  for(const p of points.values()) {
    if(p===held){p.vx=p.vy=0;continue;}
    p.vx=(p.vx-p.x*.0009*heat)*.75; p.vy=(p.vy-p.y*.0009*heat)*.75;
    p.x+=p.vx; p.y+=p.vy;
  }
}
function wake() {
  heat=1;
  if(!frame) frame=requestAnimationFrame(tick);
}
function tick() {
  frame=0; physics(); heat*=.954;
  if(autoFit) fitCamera();
  paint();
  if(heat>.012) frame=requestAnimationFrame(tick);
}
function fitCamera() {
  if(!points.size)return;
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for(const p of points.values()){left=Math.min(left,p.x);right=Math.max(right,p.x);top=Math.min(top,p.y);bottom=Math.max(bottom,p.y);}
  scale=Math.min(2,Math.max(1,view.clientWidth-48)/Math.max(40,right-left),Math.max(1,view.clientHeight-48)/Math.max(40,bottom-top));
  x=view.clientWidth/2-(left+right)*scale/2; y=view.clientHeight/2-(top+bottom)*scale/2;
}
function fit(){autoFit=true;fitCamera();paint();}
function zoom(factor,cx=view.clientWidth/2,cy=view.clientHeight/2){
  autoFit=false;
  const next=Math.max(Math.min(scale,.025),Math.min(8,scale*factor));
  x=cx-(cx-x)*next/scale; y=cy-(cy-y)*next/scale; scale=next; paint();
}
function paint(){
  const w=view.clientWidth,h=view.clientHeight,dpr=Math.min(devicePixelRatio||1,2);
  if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);}
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
  ctx.strokeStyle=colors.line;ctx.beginPath();
  for(const [a,b] of links){ctx.moveTo(x+a.x*scale,y+a.y*scale);ctx.lineTo(x+b.x*scale,y+b.y*scale);}
  ctx.stroke();
  const labels=[];
  const path = new Set(pathTo(selected).map(n=>n.id));
  if (path.size) {
    ctx.strokeStyle=colors.hub; ctx.lineWidth=2; ctx.beginPath();
    for (const [a,b] of links) if (path.has(b.n.id)) {
      ctx.moveTo(x+a.x*scale,y+a.y*scale); ctx.lineTo(x+b.x*scale,y+b.y*scale);
    }
    ctx.stroke(); ctx.lineWidth=1;
  }
  for(const p of points.values()){
    const px=x+p.x*scale,py=y+p.y*scale;
    if(px<0||py<0||px>w||py>h)continue;
    ctx.fillStyle=path.has(p.n.id)?colors.hub:p.n.state==='paused'?colors.paused:p.hub?colors.branch:colors.text;
    const r=Math.max(2,Math.min(14,p.r*Math.sqrt(scale)));
    ctx.beginPath();ctx.arc(px,py,r,0,Math.PI*2);ctx.fill();
    if(p.n.id===selected) {
      ctx.beginPath();ctx.arc(px,py,r+4,0,Math.PI*2);ctx.stroke();
    }
    if(path.has(p.n.id)||scale>1.3||p.hub||!p.n.parent)labels.push({p,px,py,r});
  }
  ctx.font='13px '+color('sans');ctx.textBaseline='middle';ctx.fillStyle=colors.text;
  const rank = ({p})=>p.n.id===selected ? 3 : path.has(p.n.id) ? 2 : !p.n.parent ? 1 : 0;
  labels.sort((a,b)=>rank(b)-rank(a));
  const used=[];
  for(const {p,px:cx,py,r} of labels){
    const label=p.n.caption || p.n.title;
    const title=label.length>32?label.slice(0,31)+'…':label;
    const width=ctx.measureText(title).width, offset=r+7;
    if(py<9 || py>h-9)continue;
    const px=[cx+offset,cx-offset-width].find(left=>left>=4 && left+width<=w-4 &&
      !used.some(l=>Math.abs(l.py-py)<18 && l.end+6>left && left+width+6>l.px));
    if(px==null) continue;
    const end=px+width;
    used.push({px,py,end});
    ctx.fillStyle=colors.back;
    ctx.fillRect(px-2,py-8,width+4,16);
    ctx.fillStyle=path.has(p.n.id)?colors.hub:colors.text;
    ctx.fillText(title,px,py);
  }
}
function hit(cx,cy){
  const rect=view.getBoundingClientRect();
  let closest=null, distance=13;
  for(const p of points.values()){
    const d=Math.hypot(cx-rect.left-x-p.x*scale,cy-rect.top-y-p.y*scale);
    if(d<distance){closest=p;distance=d;}
  }
  return closest;
}
const pointers = new Map();
let dragged = false, start;
view.onpointerdown = e => {
  if (e.button !== 0) return;
  if (!pointers.size) { held=hit(e.clientX,e.clientY); dragged = false; start = [e.clientX,e.clientY]; }
  else held=null;
  pointers.set(e.pointerId,[e.clientX,e.clientY]);
  e.target.setPointerCapture(e.pointerId);
};
view.onpointermove = e => {
  const old = pointers.get(e.pointerId);
  if (!old) {canvas.title=hit(e.clientX,e.clientY)?.n.title||'';return;}
  const other = [...pointers.entries()].find(([id])=>id !== e.pointerId)?.[1];
  dragged ||= Math.hypot(e.clientX-start[0], e.clientY-start[1]) > 4 || !!other;
  if (other) {
    const before = Math.hypot(old[0]-other[0],old[1]-other[1]);
    const after = Math.hypot(e.clientX-other[0],e.clientY-other[1]);
    const r = view.getBoundingClientRect();
    if (before && after) zoom(after/before,(old[0]+other[0])/2-r.left,(old[1]+other[1])/2-r.top);
  }
  if (dragged && held) {
    autoFit=false; held.x+=(e.clientX-old[0])/scale; held.y+=(e.clientY-old[1])/scale; wake(); paint();
  } else if (dragged) {
    autoFit=false;
    x += (e.clientX-old[0])/(other ? 2 : 1);
    y += (e.clientY-old[1])/(other ? 2 : 1);
    paint();
  }
  pointers.set(e.pointerId,[e.clientX,e.clientY]);
};
view.onpointerup = view.onpointercancel = e => {
  pointers.delete(e.pointerId);
  if(held && !dragged && e.type==='pointerup'){selected=held.n.id;updateTrail();paint();}
  held=null;
};
view.addEventListener('click', e => { if (dragged && e.detail) e.stopPropagation(); },true);
view.addEventListener('wheel',e=>{
  e.preventDefault();
  const r = view.getBoundingClientRect();
  const pixels=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?view.clientHeight:1);
  zoom(Math.exp(-Math.max(-180,Math.min(180,pixels))*(e.ctrlKey?.009:.0025)),e.clientX-r.left,e.clientY-r.top);
},{passive:false});
$('search').oninput = () => { matchPage=0; if (mode==='graph') search(); else renderWork(); };
$('fit').onclick = fit;
$('out').onclick = () => zoom(1/1.2);
$('in').onclick = () => zoom(1.2);
view.onkeydown = e => {
  const shifts = {ArrowLeft:[60,0],ArrowRight:[-60,0],ArrowUp:[0,60],ArrowDown:[0,-60]};
  if (Object.hasOwn(shifts,e.key)) {
    autoFit=false;
    x += shifts[e.key][0];
    y += shifts[e.key][1];
    paint();
  } else if (e.key === 'Home') fit();
  else if (e.key === '+' || e.key === '=') zoom(1.2);
  else if (e.key === '-') zoom(1/1.2);
  else return;
  e.preventDefault();
};
new ResizeObserver(()=>{if(autoFit)fitCamera();paint();}).observe(view);
function rows(id, values, empty) {
  $(id).replaceChildren(...(values.length ? values : [empty]).map(value=>{
    const li = document.createElement('li');
    li.textContent = value;
    return li;
  }));
}
let snapshot, mode = 'tree';
function renderWork() {
  if (snapshot && mode!=='graph') workTree(snapshot.graph, $('scope').value, $('search').value.trim().toLowerCase(), mode, $('work'));
}
function changeMode(next) {
  mode = next;
  if (mode!=='graph' && $('scope').value==='all') $('scope').value='current';
  $('graph-panel').hidden = mode!=='graph';
  $('work').hidden = mode==='graph';
  for (const b of $('views').children) b.setAttribute('aria-pressed',String(b.dataset.mode===mode));
  $('scope-label').hidden = mode==='calendar';
  if (snapshot) changeView($('scope').value);
}
for (const b of $('views').children) b.onclick = ()=>changeMode(b.dataset.mode);

let waits = new Map();
const filters = {
  actions: ['Next actions', n=>n.type==='next-action' && n.state==='active'],
  waiting: ['People', n=>waits.get(n.id)?.trigger===false],
  triggers: ['Events', n=>waits.get(n.id)?.trigger],
  past: ['Past follow-up', n=>waits.get(n.id)?.past],
  paused: ['Paused projects', n=>n.type==='project' && n.state==='paused'],
  someday: ['Someday', n=>n.state==='someday'],
};
function changeView(value) {
  $('scope').value = value;
  autoFit = true;
  render(snapshot);
}
const issueLabels = {
  duplicateId:'Repeated identity', missingParent:'Missing parent', invalidParent:'Unexpected parent',
  cycle:'Circular parent link', missingCondition:'Pause without a return condition',
  activeWithoutAction:'Active project without an action', blockedResume:'Automatic pause with an active action',
  incompleteWait:'Incomplete wait', unreadableDate:'Unclear follow-up date',
};
function reviewTree(review,all,scope) {
  waits = new Map((review?.waits || []).map(w=>[w.id,w]));
  $('counts').hidden = $('review').hidden = !review || mode==='calendar';
  if (!review) return;
  const items = [...all.values()].filter(n=>!n.archived && n.type!=='calendar');
  $('counts').replaceChildren(...Object.entries(filters).map(([key,[name,match]])=>{
    const b = button(name,()=>changeView(scope===key ? 'current' : key));
    b.setAttribute('aria-pressed',String(scope===key));
    const count = document.createElement('strong');
    count.textContent = items.filter(match).length;
    b.prepend(count);
    return b;
  }));
  if (reviewTree.previous === review) return;
  reviewTree.previous = review;
  const findings = $('findings');
  const opened = new Set([...findings.querySelectorAll('details[open]')].map(el=>el.dataset.group));
  findings.replaceChildren();
  function group(key,label,ids) {
    if (!ids.length) return;
    const details = document.createElement('details');
    details.dataset.group = key;
    details.open = opened.has(key);
    const summary = document.createElement('summary');
    summary.textContent = label+' · '+ids.length;
    details.append(summary);
    const fill = () => {
      if (!details.open || details.childElementCount>1) return;
      for (const id of ids) {
        const n = all.get(id);
        if (!n) continue;
        const row = button(n.caption || n.title,()=>{
          $('scope').value='all';
          changeMode('graph');
          choose(id);
          $('review').open = false;
          $('trail').scrollIntoView({block:'nearest'});
        });
        const names = waits.get(id)?.projects.map(p=>all.get(p)?.title).filter(Boolean);
        if (names?.length) {
          const links = document.createElement('small');
          links.textContent = 'References '+names.join(', ');
          row.prepend(links);
        }
        details.append(row);
      }
    };
    details.ontoggle = fill;
    fill();
    findings.append(details);
  }
  for (const [key,ids] of Object.entries(review.issues)) group(key,issueLabels[key],ids);
  const related = review.waits.filter(w=>w.projects.length && !w.projects.includes(all.get(w.id)?.parent));
  group('linked','Waits mentioning another project',related.map(w=>w.id));
  const roots = review.waits.filter(w=>all.get(w.id)?.parent==null);
  $('review-summary').textContent = review.total+' saved items · '+review.currentRoots+' current top-level items · '+
    roots.length+' top-level waits. Project references are clues for review. No items are moved.';
}

const timestamp = value => new Date(value).toLocaleString(undefined, {dateStyle:'short',timeStyle:'short'});
function render(data) {
  snapshot = data;
  const checks = data.connections.filter(c => c.name === 'Echo' || c.name === 'Hermes');
  $('sync').hidden = !checks.length && !data.lastChange;
  $('sync').dataset.error = String(checks.some(c => c.status === 'Check failed'));
  $('checks').replaceChildren(...checks.map(c => {
    const row = document.createElement('span');
    const checked = c.checkedAt ? timestamp(c.checkedAt) : '';
    const status = c.status === 'Last check succeeded' ? 'Checked' : c.status;
    const previous = c.lastSuccess && c.lastSuccess !== c.checkedAt ? 'Last success ' + timestamp(c.lastSuccess) : '';
    row.textContent = [c.name, status, checked, previous, c.minutes === 0 && 'Manual only', c.help].filter(Boolean).join(' · ');
    return row;
  }));
  const change = data.lastChange;
  $('latest').textContent = [data.graph.reviewing && 'Echo review unfinished',
    change && 'Tree change seen ' + timestamp(change.at) + ' · ' + change.summary].filter(Boolean).join(' · ');

  index.clear(); children.clear();
  const scope = $('scope').value;
  const all = new Map(data.graph.nodes.map(n => [n.id,n]));
  reviewTree(data.graph.review,all,scope);
  for (const n of all.values()) {
    if (scope === 'current' && (n.type === 'calendar' || n.archived || ['done','resolved','someday'].includes(n.state))) continue;
    if (filters[scope] && (n.archived || !filters[scope][1](n))) continue;
    // Keep parent context even if the parent itself would be filtered out.
    for (let item = n; item && !index.has(item.id); item = all.get(item.parent)) index.set(item.id,item);
  }
  for (const n of index.values()) {
    const parent = index.has(n.parent) ? n.parent : null;
    if (!children.has(parent)) children.set(parent,[]);
    children.get(parent).push(n);
  }
  if (!index.has(selected)) selected=null;
  $('source').textContent = data.graph.source + (Number.isInteger(data.graph.revision) ? ' · revision ' + data.graph.revision : '');
  $('app').textContent = data.instructions.app;
  $('workflow').textContent = data.instructions.workflow;
  rows('changes',data.changes.map(c => c.at+' · '+c.summary),'No changes recorded.');
  rows('connections',data.connections.map(c => [
    c.name, c.status, c.checkedAt && new Date(c.checkedAt).toLocaleTimeString(),
    c.minutes === 0 ? 'Manual checks' : c.minutes && 'Every ' + c.minutes + ' min', c.help,
  ].filter(Boolean).join(' · ')),'No connections.');
  const link = $('settings');
  link.hidden = true;
  if (data.settingsUrl) {
    const url = new URL(data.settingsUrl,location.href);
    if (['http:','https:'].includes(url.protocol)) {link.href=url.href;link.hidden=false;}
  }
  if (mode==='graph') {
    matchPage=0; search(); layout(); if(autoFit)fitCamera();paint();
  } else renderWork();
}
$('scope').onchange = () => {
  if (!snapshot) return;
  if ($('scope').value==='all' && mode!=='graph') return changeMode('graph');
  autoFit = true;
  render(snapshot);
};
async function load(refresh, background = false) {
  const control = $('refresh'), status = $('status');
  if (control.disabled || (background && document.hidden)) return;
  control.disabled = true;
  if (!background) {
    status.dataset.error = 'false';
    status.textContent = refresh ? 'Refreshing…' : 'Loading hierarchy…';
  }
  try {
    const res = await fetch(refresh ? '/api/dashboard/refresh' : '/api/dashboard', refresh ?
      {method:'POST',headers:{'Content-Type':'application/json'},body:'{}',mode:'same-origin'} : {mode:'same-origin'});
    if (!res.ok) throw new Error('Request failed ('+res.status+').');
    const data = await res.json();
    if (background && data.errors.length && !data.graph.nodes.length && snapshot?.graph.nodes.length) {
      status.dataset.error = 'true';
      status.textContent = data.errors.join(' · ');
      return;
    }
    render(data);
    status.dataset.error = String(!!data.errors.length);
    status.textContent = data.errors.join(' · ') || (refresh ? 'Refreshed.' : data.graph.nodes.length ? '' : 'The hierarchy is empty.');
  } catch (error) {
    status.dataset.error = 'true';
    status.textContent = (refresh ? 'Refresh failed. ' : 'Could not load hierarchy. ')+error.message;
  } finally { control.disabled = false; }
}
$('refresh').onclick = () => load(true);
load(false);
// Read the local tree without starting extra evidence or model checks.
setInterval(() => load(false,true),60000);
