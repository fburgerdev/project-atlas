'use strict';
const $ = id => document.getElementById(id);
const view = $('viewport');
const index = new Map(), children = new Map();
let selected = null, page = 0, matchPage = 0, bounds, scale = 1, x = 0, y = 0;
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
  page = matchPage = 0;
  $('search').value = '';
  search();
  draw();
  document.querySelector('.current')?.focus({preventScroll:true});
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
  const results = [...index.values()].filter(n => n.title.toLowerCase().includes(query));
  el.append(document.createTextNode(results.length + (results.length === 1 ? ' match' : ' matches')));
  const list = document.createElement('div');
  for (const n of results.slice(matchPage * 8, matchPage * 8 + 8)) {
    const b = button(n.title, () => choose(n.id));
    b.title = pathTo(n.id).map(a => a.title).join(' › ');
    b.setAttribute('aria-label', b.title);
    list.append(b);
  }
  const pager = document.createElement('div');
  pager.className = 'pager';
  paginate(pager, results.length, 8, matchPage, i => { matchPage = i; search(); });
  el.append(list, pager);
}
function transform() { $('world').style.transform = 'translate('+x+'px,'+y+'px) scale('+scale+')'; }
function fit() {
  if (!bounds) return;
  scale = Math.min(1.25, (view.clientWidth - 24) / bounds.w, (view.clientHeight - 24) / bounds.h);
  x = view.clientWidth/2 - bounds.cx * scale;
  y = view.clientHeight/2 - bounds.cy * scale;
  transform();
}
function zoom(factor, cx = view.clientWidth/2, cy = view.clientHeight/2) {
  const next = Math.max(.25, Math.min(3, scale * factor));
  x = cx - (cx - x) * next / scale;
  y = cy - (cy - y) * next / scale;
  scale = next;
  transform();
}
function draw() {
  const active = index.get(selected);
  const trail = $('trail');
  trail.replaceChildren(button('GTD brain', () => choose(null)));
  for (const n of pathTo(selected)) trail.append('›', button(n.title, () => choose(n.id)));
  const compact = view.clientWidth < 620;
  const size = compact ? 3 : 6;
  const items = children.get(selected) || [];
  page = Math.max(0, Math.min(page, Math.ceil(items.length/size)-1));
  const visible = items.slice(page*size,(page+1)*size);
  const origin = {id:selected, title:active?.title ?? 'GTD brain', meta:active ? kind(active) : index.size+' items', role:'current', x:0, y:0};
  const points = [origin];
  if (active && !compact) {
    const p = index.get(active.parent);
    points.push({id:p?.id ?? null,title:p?.title ?? 'GTD brain',meta:'Parent',role:'parent',x:-240,y:0});
  }
  visible.forEach((n,i) => points.push({id:n.id,title:n.title,meta:kind(n),role:'child',
    x:compact ? 35 : 250, y:compact ? 104+i*80 : (i-(visible.length-1)/2)*82}));
  $('nodes').replaceChildren();
  $('edges').replaceChildren();
  for (const p of points) {
    const b = button('', () => choose(p.id));
    b.className = 'node '+p.role;
    b.style.left = p.x+'px'; b.style.top = p.y+'px';
    b.title = p.title;
    const title = document.createElement('strong'), meta = document.createElement('small');
    title.textContent = p.title; meta.textContent = p.meta;
    b.append(title,meta);
    $('nodes').append(b);
    if (p === origin) continue;
    const line = document.createElementNS('http://www.w3.org/2000/svg','path');
    line.setAttribute('d',compact ? 'M -80 0 H -88 V '+p.y+' H '+p.x : 'M 0 0 C '+p.x/2+' 0 '+p.x/2+' '+p.y+' '+p.x+' '+p.y);
    $('edges').append(line);
  }
  const xs = points.map(p=>p.x), ys = points.map(p=>p.y);
  bounds = {w:Math.max(...xs)-Math.min(...xs)+184,h:Math.max(...ys)-Math.min(...ys)+66,
    cx:(Math.max(...xs)+Math.min(...xs))/2,cy:(Math.max(...ys)+Math.min(...ys))/2};
  fit();
  paginate($('pages'),items.length,size,page,i=>{page=i;draw();});
}
const pointers = new Map();
let dragged = false, start;
view.onpointerdown = e => {
  if (e.button !== 0) return;
  if (!pointers.size) { dragged = false; start = [e.clientX,e.clientY]; }
  pointers.set(e.pointerId,[e.clientX,e.clientY]);
  e.target.setPointerCapture(e.pointerId);
};
view.onpointermove = e => {
  const old = pointers.get(e.pointerId);
  if (!old) return;
  const other = [...pointers.entries()].find(([id])=>id !== e.pointerId)?.[1];
  dragged ||= Math.hypot(e.clientX-start[0], e.clientY-start[1]) > 4 || !!other;
  if (other) {
    const before = Math.hypot(old[0]-other[0],old[1]-other[1]);
    const after = Math.hypot(e.clientX-other[0],e.clientY-other[1]);
    const r = view.getBoundingClientRect();
    if (before && after) zoom(after/before,(old[0]+other[0])/2-r.left,(old[1]+other[1])/2-r.top);
  }
  if (dragged) {
    x += (e.clientX-old[0])/(other ? 2 : 1);
    y += (e.clientY-old[1])/(other ? 2 : 1);
    transform();
  }
  pointers.set(e.pointerId,[e.clientX,e.clientY]);
};
view.onpointerup = view.onpointercancel = e => pointers.delete(e.pointerId);
view.addEventListener('click', e => { if (dragged && e.detail) e.stopPropagation(); },true);
view.addEventListener('wheel',e=>{
  e.preventDefault();
  const r = view.getBoundingClientRect();
  zoom(Math.exp(-Math.sign(e.deltaY)*.12),e.clientX-r.left,e.clientY-r.top);
},{passive:false});
$('search').oninput = () => { matchPage=0; search(); };
$('fit').onclick = fit;
$('out').onclick = () => zoom(1/1.2);
$('in').onclick = () => zoom(1.2);
view.onkeydown = e => {
  const shifts = {ArrowLeft:[60,0],ArrowRight:[-60,0],ArrowUp:[0,60],ArrowDown:[0,-60]};
  if (Object.hasOwn(shifts,e.key)) {
    x += shifts[e.key][0];
    y += shifts[e.key][1];
    transform();
  } else if (e.key === 'Home') fit();
  else if (e.key === '+' || e.key === '=') zoom(1.2);
  else if (e.key === '-') zoom(1/1.2);
  else return;
  e.preventDefault();
};
new ResizeObserver(draw).observe(view);
function rows(id, values, empty) {
  $(id).replaceChildren(...(values.length ? values : [empty]).map(value=>{
    const li = document.createElement('li');
    li.textContent = value;
    return li;
  }));
}
function render(data) {
  index.clear(); children.clear();
  for (const n of data.graph.nodes) index.set(n.id,n);
  for (const n of index.values()) {
    const parent = index.has(n.parent) ? n.parent : null;
    if (!children.has(parent)) children.set(parent,[]);
    children.get(parent).push(n);
  }
  if (!index.has(selected)) selected=null;
  $('source').textContent = data.graph.source;
  $('app').textContent = data.instructions.app;
  $('workflow').textContent = data.instructions.workflow;
  rows('changes',data.changes.map(c => c.at+' · '+c.summary),'No changes recorded.');
  rows('connections',data.connections.map(c => c.name+' · '+c.status),'No connections.');
  const link = $('settings');
  link.hidden = true;
  if (data.settingsUrl) {
    const url = new URL(data.settingsUrl,location.href);
    if (['http:','https:'].includes(url.protocol)) {link.href=url.href;link.hidden=false;}
  }
  matchPage=0; search(); draw();
}
async function load(refresh) {
  const control = $('refresh'), status = $('status');
  control.disabled = true;
  status.dataset.error = 'false';
  status.textContent = refresh ? 'Refreshing…' : 'Loading hierarchy…';
  try {
    const res = await fetch(refresh ? '/api/dashboard/refresh' : '/api/dashboard', refresh ?
      {method:'POST',headers:{'Content-Type':'application/json'},body:'{}',mode:'same-origin'} : {mode:'same-origin'});
    if (!res.ok) throw new Error('Request failed ('+res.status+').');
    const data = await res.json();
    render(data);
    status.dataset.error = String(!!data.errors.length);
    status.textContent = data.errors.join(' · ') || (refresh ? 'Refreshed.' : index.size ? '' : 'The hierarchy is empty.');
  } catch (error) {
    status.dataset.error = 'true';
    status.textContent = (refresh ? 'Refresh failed. ' : 'Could not load hierarchy. ')+error.message;
  } finally { control.disabled = false; }
}
$('refresh').onclick = () => load(true);
load(false);
