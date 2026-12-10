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
const types = {
  area: ['Area', '#66dabf', '◆'],
  project: ['Project', '#86afff', '■'],
  'next-action': ['Next action', '#e4df78', '▲'],
  'waiting-for': ['Waiting for', '#ffb379', '▼'],
  calendar: ['Calendar', '#ee98b6', '■'],
  someday: ['Someday', '#c4acf9', '●']
};
const horizon = ['Horizon', '#ffdc9b', '◆'];
function styleFor(type) {
  if (type.startsWith('horizon-')) return horizon;
  return types[type] || [type.replaceAll('-', ' '), '#cad0df', '●'];
}
function kind(n) {
  if (/^horizon-\d+$/.test(n.type)) return 'Horizon · ' + Number(n.type.slice(8)).toLocaleString('en-US') + ' ft';
  return styleFor(n.type)[0];
}
function caption(n) { return n.title + ' · ' + kind(n); }
for (const tab of document.querySelectorAll('[data-view]')) {
  tab.onclick = () => {
    for (const page of document.querySelectorAll('.page')) page.hidden = page.id !== tab.dataset.view;
    for (const item of document.querySelectorAll('[data-view]')) item.removeAttribute('aria-current');
    tab.setAttribute('aria-current', 'page');
    if (!$( 'workspace').hidden) { if (autoFit) fitCamera(); paint(); }
  };
}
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
  const results = [...index.values()].filter(n => n.title.toLowerCase().includes(query));
  el.append(document.createTextNode(results.length + (results.length === 1 ? ' match' : ' matches')));
  const list = document.createElement('div');
  for (const n of results.slice(matchPage * 8, matchPage * 8 + 8)) {
    const b = button(caption(n), () => choose(n.id));
    b.title = pathTo(n.id).map(a => a.title).join(' › ');
    b.setAttribute('aria-label', b.title + ' · ' + kind(n));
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
const color = (key, fallback) => palette.getPropertyValue('--'+key).trim() || fallback;
const colors = {line:color('faint','#646780'),text:color('moon','#c9cde0'),hub:color('amber','#f5b75c'),branch:color('sea','#2fbfb0')};

function updateTrail() {
  const trail = $('trail');
  trail.replaceChildren(button('GTD brain', () => choose(null)));
  for (const n of pathTo(selected)) trail.append('›', button(n.id === selected ? caption(n) : n.title, () => choose(n.id)));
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
  if(!points.size || !view.clientWidth || !view.clientHeight)return;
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
  for(const p of points.values()){
    const px=x+p.x*scale,py=y+p.y*scale;
    if(px<0||py<0||px>w||py>h)continue;
    const [,fill,shape] = styleFor(p.n.type);
    const r=Math.max(3.5,Math.min(14,p.r*Math.sqrt(scale)));
    ctx.fillStyle=fill;
    ctx.beginPath();
    if(shape==='●') ctx.arc(px,py,r,0,Math.PI*2);
    else if(shape==='■') ctx.rect(px-r,py-r,2*r,2*r);
    else if(shape==='◆') {
      ctx.moveTo(px,py-r);ctx.lineTo(px+r,py);ctx.lineTo(px,py+r);ctx.lineTo(px-r,py);ctx.closePath();
    } else {
      const dy=shape==='▲'?r:-r;
      ctx.moveTo(px,py-dy);ctx.lineTo(px+r,py+dy);ctx.lineTo(px-r,py+dy);ctx.closePath();
    }
    ctx.fill();
    if(p.n.id===selected) {
      ctx.strokeStyle=colors.text;ctx.beginPath();ctx.arc(px,py,r+3,0,Math.PI*2);ctx.stroke();
    }
    if(p.n.id===selected||scale>1.3||p.hub)labels.push({p,px:px+r+3,py});
  }
  ctx.font='12px system-ui';ctx.textBaseline='middle';ctx.fillStyle=colors.text;
  labels.sort((a,b)=>Number(b.p.n.id===selected)-Number(a.p.n.id===selected));
  const used=[];
  for(const {p,px,py} of labels){
    const title=p.n.title.length>32?p.n.title.slice(0,31)+'…':p.n.title;
    const end=px+ctx.measureText(title).width;
    if(used.some(l=>Math.abs(l.py-py)<14 && l.end>px && end>l.px))continue;
    used.push({px,py,end});ctx.fillText(title,px,py);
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
  if (!old) {const point=hit(e.clientX,e.clientY);canvas.title=point?caption(point.n):'';return;}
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
$('search').oninput = () => { matchPage=0; search(); };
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
function render(data) {
  index.clear(); children.clear();
  for (const n of data.graph.nodes) index.set(n.id,n);
  for (const n of index.values()) {
    const parent = index.has(n.parent) ? n.parent : null;
    if (!children.has(parent)) children.set(parent,[]);
    children.get(parent).push(n);
  }
  const legend = new Map([...index.values()].map(n => {const style=styleFor(n.type); return [style[0],style];}));
  $('legend').replaceChildren(...Array.from(legend.values(), ([name,fill,shape]) => {
    const item=document.createElement('span'), mark=document.createElement('b');
    mark.textContent=shape; mark.style.color=fill; mark.setAttribute('aria-hidden','true');
    item.append(mark,name); return item;
  }));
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
  matchPage=0; search(); layout(); if(autoFit)fitCamera();paint();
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
