import { mountFrame } from './frame.js';
import { addDaysLocal, columns, hm, pad, ymd } from './layout.js';
import { dayEntries, hierarchy, kindOf, matches, readable, relationLabel, sources, tint, visibleDays, whenLabel } from './view.js';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const names = { commitment: 'Confirmed', landscape: 'Tentative', task: 'Task', 'follow-up': 'Follow-up', athena: 'Athena', agora: 'Agora' };
const mobile = matchMedia('(max-width: 700px)');
const state = {
  anchor: new Date(), view: mobile.matches ? 'day' : 'week', filters: {}, color: '', chase: false,
  entries: [], lookups: {}, status: null, busy: false, viewRefreshedAt: null, agenda: false,
};
let trees = {};
const fmt = (date, options) => date.toLocaleDateString('en-GB', options);
function options(select, choices, selected) {
  select.replaceChildren(...choices.map(([id, label]) => new Option(label, id)));
  select.value = choices.some(([id]) => id === selected) ? selected : '';
  return select.value;
}
function controls() {
  const colors = [['', 'Category']];
  for (const s of sources) {
    const tree = trees[s] = hierarchy(state.lookups[s]);
    $(s + '-field').hidden = !tree.enabled;
    const choices = [...tree.nodes.keys()].map(id => [id, tree.pathLabel(id)]).sort((a,b) => a[1].localeCompare(b[1]));
    state.filters[s] = options($(s), [['', 'All ' + names[s]], ...choices], state.filters[s]);
    if (tree.enabled) colors.push([s, s === 'athena' ? 'Athena branch' : 'Agora']);
  }
  $('color-field').hidden = colors.length === 1;
  state.color = options($('color'), colors, state.color);
}

function card(e, caption, position = '') {
  const kind = kindOf(e), title = readable(e.title), cue = names[kind] || 'Entry';
  const color = tint(e, state.color, trees);
  const label = cue + ' · ' + title + ' · ' + whenLabel(e);
  return '<button class="entry ' + esc(kind) + '" data-entry="' + esc(e.id) + '" title="' + esc(label) +
    '" aria-label="' + esc(label) + '" style="' + position + (color ? ';--ink:' + color : '') + '">' +
    '<span class="entry-meta">' + esc(caption) + '</span><strong>' + esc(title) + '</strong></button>';
}

function summarize(groups) {
  const counts = new Map(), seen = new Set();
  for (const g of groups) {
    for (const e of [...g.allDay,...g.tasks,...g.timed.map(p=>p.entry)]) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      const key = kindOf(e);
      counts.set(key,(counts.get(key)||0)+1);
    }
  }
  const legend = $('legend');
  legend.replaceChildren();
  for (const kind of ['commitment','task','landscape','follow-up']) {
    if (!counts.has(kind)) continue;
    const item = document.createElement('span');
    if (!state.color) item.className = kind;
    item.textContent = names[kind] + ' · ' + counts.get(kind);
    legend.append(item);
  }
  if (!seen.size) legend.textContent = 'No dated entries in this view';
}

function agenda(groups, days) {
  return groups.map((group,i)=>{
    const entries = [...group.allDay,...group.tasks,...group.timed.map(p=>p.entry)];
    entries.sort((a,b)=>Number(b.allDay)-Number(a.allDay) || Date.parse(a.start)-Date.parse(b.start));
    const day = fmt(days[i],{weekday:'long',day:'numeric',month:'short'});
    const items = entries.map(e=>card(e, (names[kindOf(e)] || 'Entry') + ' · ' + whenLabel(e))).join('');
    return '<section><h2>'+esc(day)+'</h2><div>'+(items || '<p>No entries</p>')+'</div></section>';
  }).join('');
}

function calendar() {
  const ds = visibleDays(state.anchor, state.view), first = ds[0], last = ds.at(-1), now = new Date();
  const dayView = state.view === 'day';
  $('period').textContent = dayView ? fmt(first, { weekday: 'long' }) : 'Week of ' + fmt(first, { day: 'numeric', month: 'long' });
  $('range').textContent = dayView ? fmt(first, { day: 'numeric', month: 'long', year: 'numeric' }) :
    new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).formatRange(first, last);
  const entries = state.entries.filter(e => matches(e, trees, state.filters, state.chase));
  const groups = ds.map(d => dayEntries(entries, d));
  const board = $('board');
  summarize(groups);
  board.classList.toggle('agenda',state.agenda);
  $('grid-view').setAttribute('aria-pressed',String(!state.agenda));
  $('agenda-view').setAttribute('aria-pressed',String(state.agenda));
  const loose = entries.filter(e => !e.start);
  $('loose').hidden = !loose.length;
  $('loose-list').innerHTML = loose.map(e => card(e, (names[kindOf(e)] || 'Entry') + ' · ' + whenLabel(e))).join('');
  if (state.agenda) {
    board.innerHTML = agenda(groups,ds);
    return;
  }
  board.style.setProperty('--days', ds.length);
  const pieces = groups.flatMap(g => g.timed);
  const begin = pieces.reduce((h, p) => Math.min(h, Math.floor(p.from / 60)), 8);
  const end = pieces.reduce((h, p) => Math.max(h, Math.ceil(p.to / 60)), 19);
  const heads = ds.map((d,i) => {
    const tag = dayView ? 'div' : 'button';
    const action = dayView ? '' : ' data-day="'+i+'" aria-label="Show '+fmt(d,{weekday:'long',day:'numeric',month:'long'})+'"';
    return '<'+tag+action+' class="day-head'+(ymd(d)===ymd(now)?' current':'')+'">'+
      fmt(d,{weekday:'short'})+' <b>'+d.getDate()+'</b></'+tag+'>';
  }).join('');
  const lane = (label, key, caption) => '<div class="row"><div class="axis lane">' + label + '</div>' +
    groups.map(g => '<div class="cell">' + g[key].map(e => card(e, caption(e))).join('') + '</div>').join('') + '</div>';
  const allDay = groups.some(g=>g.allDay.length) ? lane('All day', 'allDay', e => names[kindOf(e)]) : '';
  const tasks = groups.some(g=>g.tasks.length) ? lane('Tasks', 'tasks', e => relationLabel(e) + (e.allDay ? '' : ' ' + hm(new Date(e.start)))) : '';
  const hours = Array.from({ length: end - begin }, (_, i) => '<div>' + pad(begin + i) + ':00</div>').join('');
  const timeline = groups.map((g, i) => {
    // Reserve room for a readable title and a pointer target even for a five-minute call.
    const minMinutes = 32;
    const blocks = columns(g.timed.map(p => {
      const from = Math.min(p.from, end * 60 - minMinutes);
      return { ...p, from, to: Math.max(p.to, from + minMinutes), short: p.to - p.from < 55 };
    })).map(p => {
      const width = 100 / p.cols;
      const style = 'top:calc(' + ((p.from / 60) - begin) + ' * var(--hour));height:calc(' + ((p.to - p.from) / 60) + ' * var(--hour));left:' + (p.col * width) + '%;width:' + width + '%';
      const caption = (kindOf(p.entry) === 'landscape' ? 'Tentative · ' : '') + (p.from === 0 && ymd(new Date(p.entry.start)) !== ymd(ds[i]) ? 'Continues' : hm(new Date(p.entry.start)));
      return card(p.entry, caption, style + (p.short ? ';--meta-display:none' : ''));
    }).join('');
    const clock = now.getHours() + now.getMinutes() / 60;
    const line = ymd(ds[i]) === ymd(now) && begin <= clock && clock < end ?
      '<span class="now" style="top:calc(' + (clock - begin) + ' * var(--hour))"></span>' : '';
    return '<div class="track">' + blocks + line + '</div>';
  }).join('');
  board.innerHTML = '<div class="row heads"><div class="axis">Local</div>' + heads + '</div>' + allDay + tasks +
    '<div class="row timeline"><div class="axis hours">' + hours + '</div>' + timeline + '</div>';
}

function details(id) {
  const e = state.entries.find(e => e.id === id);
  if (!e) return;
  $('detail-title').textContent = readable(e.title);
  $('detail-kind').textContent = names[kindOf(e)] || 'Entry';
  const fields = [['When', whenLabel(e)], ['Project', readable(e.project)]];
  for (const s of sources) {
    if (trees[s].enabled) fields.push([names[s], trees[s].assigned(e,s).map(id => trees[s].pathLabel(id) || id).join('\n')]);
  }
  fields.push(['Location', e.location], ['Guests', e.guests?.join(', ')], ['Notes', e.notes],
    ['Source', kindOf(e) === 'follow-up' ? 'Waiting For' : e.owner==='athena' ? 'Athena' : 'Chronos']);
  $('detail-data').innerHTML = fields.filter(([, value]) => value).map(([k,v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('');
  for (const [label, url] of [['Join meeting', e.meet], ['Open in Google Calendar', e.link]]) {
    if (!url || !/^https:\/\//i.test(url)) continue;
    const link = document.createElement('a');
    link.textContent = label;
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const term = document.createElement('dt'), data = document.createElement('dd');
    term.textContent = 'Link';
    data.append(link);
    $('detail-data').append(term, data);
  }
  if (!$('details').open) {
    detailScroll = window.scrollY;
    $('details').show();
    $('close').focus();
  }
  $('details').dataset.entry = id;
}

function stamp(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'No refresh recorded';
  return new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}
function connections() {
  const status = state.status || {};
  const labels = [
    ['mnemo', 'Private calendar', 'Available', 'Unavailable'],
    ['waitingFor', 'Waiting For', 'Available', 'Unavailable'],
    ['google', 'Google Calendar', 'Connected', 'Disconnected'],
    ...sources.map(id => [id, names[id], 'Enabled', 'Disabled']),
  ];
  const rows = labels.map(([id, name, yes, no]) => {
    const info = status.sources?.[id] || state.lookups[id] || {};
    const condition = info.error ? 'Unavailable' : info.enabled === true ? yes : info.enabled === false ? no : 'Unknown';
    const note = info.refreshedAt ? 'Last success · ' + stamp(info.refreshedAt) : 'No refresh recorded';
    const link = /^https?:\/\//i.test(info.manageUrl || '') ?
      '<p><a href="' + esc(info.manageUrl) + '" aria-label="Manage ' + esc(name) + ' in Atlas">Manage in Atlas ↗</a></p>' : '';
    return '<article class="source"><div><h2>' + esc(name) + '</h2><p>' + esc(note) + '</p>' + link +
      '</div><b>' + esc(condition) + '</b>' + (info.error ? '<p class="error">' + esc(info.error) + '</p>' : '') + '</article>';
  }).join('');
  const summary = [];
  const rebuilt = status.refreshedAt || state.viewRefreshedAt;
  if (rebuilt) summary.push('View refreshed ' + stamp(rebuilt));
  if (Number.isInteger(status.pending)) summary.push(status.pending + ' pending');
  if (Number.isInteger(status.conflicts)) summary.push(status.conflicts + ' conflicts');
  $('sources').innerHTML = rows + (status.error ? '<p class="error">' + esc(status.error) + '</p>' : '') +
    (summary.length ? '<p class="sync-summary">' + esc(summary.join(' · ')) + '</p>' : '');
}

async function request(path, method = 'GET') {
  const res = await fetch(path, { method, cache: 'no-store' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'HTTP ' + res.status);
  }
  return res.json();
}
async function load(refresh) {
  if (state.busy) throw new Error('Calendar refresh already in progress');
  state.busy = true;
  $('refresh').disabled = true;
  $('notice').textContent = refresh ? 'Updating calendar info…' : 'Loading calendar…';
  let error;
  if (refresh) {
    try {
      const result = await request('/api/view/refresh', 'POST');
      if (result.ok === false || result.error) throw new Error(result.error || 'View could not be rebuilt');
      state.viewRefreshedAt = new Date().toISOString();
    }
    catch (e) { error = 'Calendar update failed · ' + e.message; }
  }
  const results = await Promise.allSettled([request('/api/entries?chase=1'), request('/api/status'), request('/api/lookups')]);
  const failures = [];
  for (const [i, key] of ['entries', 'status', 'lookups'].entries()) {
    const result = results[i];
    if (result.status === 'fulfilled') {
      if (key !== 'entries') state[key] = result.value;
      else if (Array.isArray(result.value.entries)) state.entries = result.value.entries;
      else failures.push('entries · Invalid response');
    } else failures.push(key + ' · ' + result.reason.message);
  }
  controls();
  reviewAssignments();
  calendar();
  connections();
  const messages = [error, ...failures].filter(Boolean);
  for (const s of sources) {
    const info = state.lookups[s];
    if (info?.enabled && info.error) messages.push(names[s] + ' · ' + info.error);
  }
  $('notice').textContent = messages.length ? messages.join(' / ') : refresh ? 'Calendar info updated.' : '';
  $('notice').classList.toggle('error', !!messages.length);
  $('refresh').disabled = false;
  state.busy = false;
  if ($('details').open) {
    if (state.entries.some(e => e.id === $('details').dataset.entry)) details($('details').dataset.entry);
    else $('details').close();
  }
  if (state.status?.reviewing) setTimeout(()=>{
    if (!state.busy && !$('assignment-review').open && !document.hidden) void load(false);
  },5000);
  if (refresh && messages.length) throw new Error(messages.join(' / '));
}

function route() {
  if ($('details').open) $('details').close();
  const settings = location.hash === '#connections';
  $('connections').hidden = !settings;
  $('calendar').hidden = settings;
  const hash = location.hash.slice(1);
  if (hash === 'day' || hash === 'week') state.view = hash;
  for (const name of ['day','week']) {
    if (!settings && state.view === name) $(name + '-link').setAttribute('aria-current','page');
    else $(name + '-link').removeAttribute('aria-current');
  }
  calendar();
  document.title = 'Chronos · ' + (settings ? 'Connections' : $(state.view + '-link').textContent);
}
for (const s of sources) $(s).onchange = () => { state.filters[s] = $(s).value; calendar(); };
$('color').onchange = () => { state.color = $('color').value; calendar(); };
$('chase').onchange = () => { state.chase = $('chase').checked; calendar(); };
$('refresh').onclick = () => $('frame-refresh').click();
mountFrame({app: 'Chronos', refresh: () => load(true), settings: () => { location.hash = 'connections'; }});
let opener;
let detailScroll = 0;
function closeDetails() {
  $('details').close();
  const replacement = Array.from($('calendar').querySelectorAll('[data-entry]')).find(el => !el.closest('[hidden]') && el.dataset.entry === $('details').dataset.entry);
  (opener?.isConnected ? opener : replacement || $('today')).focus({preventScroll: true});
  window.scrollTo(0, detailScroll);
}
$('close').onclick = closeDetails;
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('details').open) closeDetails();
});
$('calendar').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.entry) { opener = button; return details(button.dataset.entry); }
  if (button.dataset.day != null) {
    state.anchor = visibleDays(state.anchor,state.view)[Number(button.dataset.day)];
    location.hash = 'day';
    return;
  }
  if (button.id === 'agenda-view' || button.id === 'grid-view') {
    state.agenda = button.id === 'agenda-view';
    return calendar();
  }
  if (button.id === 'today') state.anchor = new Date();
  else if (['prev', 'next'].includes(button.id)) state.anchor = addDaysLocal(state.anchor, (button.id === 'next' ? 1 : -1) * (state.view === 'week' ? 7 : 1));
  else return;
  calendar();
});
mobile.addEventListener('change', () => {
  if (!['#day','#week'].includes(location.hash)) { state.view = mobile.matches ? 'day' : 'week'; route(); }
});
window.addEventListener('hashchange', route);
route();
controls();
calendar();
load(false);

function reviewAssignments() {
  const panel=$('assignment-review');
  const pending=state.entries.filter(e=>e.reviewKey);
  panel.hidden=!pending.length;
  panel.querySelector('summary').textContent='Where do these events belong? · '+pending.length;
  const list=panel.querySelector('div');
  list.replaceChildren();
  const candidates=(state.lookups.athena?.nodes || []).filter(n=>!n.archived && ['cause','area','project'].includes(n.type));
  const groups=new Map();
  for (const e of pending) {
    const key=e.suggestion || e.project || 'No project label';
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(e);
  }
  for (const [label,rows] of groups) {
    const group=document.createElement('fieldset');
    const legend=document.createElement('legend');
    legend.textContent=(candidates.find(n=>n.id===label)?.title || label)+' · '+rows.length;
    group.append(legend);
    const checks=rows.map(e=>{
      const line=document.createElement('label');
      const box=document.createElement('input');
      box.type='checkbox';
      box.checked=true;
      line.append(box,document.createTextNode([e.when||e.start,e.title].filter(Boolean).join(' · ')));
      group.append(line);
      return box;
    });
    const target=document.createElement('select');
    target.setAttribute('aria-label','Owner for selected events');
    options(target,[['','Choose a destination'],['private','Keep private in Chronos'],
      ...candidates.map(n=>[n.id,trees.athena.pathLabel(n.id)])],rows[0].suggestion || '');
    const apply=document.createElement('button');
    apply.textContent='Apply to checked events';
    apply.onclick=async()=>{
      const keys=rows.filter((_,i)=>checks[i].checked).map(e=>e.reviewKey);
      if (!target.value || !keys.length) { $('notice').textContent='Select events and a destination.'; return; }
      apply.disabled=true;
      try {
        const response=await fetch('/api/view/assign',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({keys,target:target.value==='private'?null:target.value})});
        if (!response.ok) throw Error((await response.json()).error);
        await load(false);
      } catch (error) { $('notice').textContent=error.message; }
      finally {apply.disabled=false;}
    };
    group.append(target,apply);
    list.append(group);
  }
}
