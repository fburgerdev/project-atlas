import { mountFrame } from './frame.js';
import { addDaysLocal, columns, hm, pad, ymd } from './layout.js';
import { dayEntries, hierarchy, kindOf, matches, readable, relationLabel, sources, tint, visibleDays, whenLabel } from './view.js';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const names = { commitment: 'Commitment', landscape: 'Landscape', task: 'Task', 'follow-up': 'Follow-up', athena: 'Athena', agora: 'Agora' };
const mobile = matchMedia('(max-width: 700px)');
const state = {
  anchor: new Date(), view: mobile.matches ? 'day' : 'week', filters: {}, color: '', chase: false,
  entries: [], lookups: {}, status: null, busy: false, viewRefreshedAt: null,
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

function calendar() {
  const ds = visibleDays(state.anchor, state.view), first = ds[0], last = ds.at(-1), now = new Date();
  const dayView = state.view === 'day';
  $('period').textContent = dayView ? fmt(first, { weekday: 'long' }) : 'Week of ' + fmt(first, { day: 'numeric', month: 'long' });
  $('range').textContent = dayView ? fmt(first, { day: 'numeric', month: 'long', year: 'numeric' }) :
    new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).formatRange(first, last);
  document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === state.view));
  const entries = state.entries.filter(e => matches(e, trees, state.filters, state.chase));
  const groups = ds.map(d => dayEntries(entries, d));
  const agenda = location.hash === '#agenda';
  $('board').hidden = agenda;
  $('agenda').hidden = !agenda;
  $('calendar-link').textContent = dayView ? 'Day' : 'Week';
  if (agenda) {
    $('agenda').innerHTML = groups.map((group, i) => {
      const rows = [...group.allDay, ...group.tasks, ...group.timed.slice().sort((a,b) => a.from - b.from).map(p => p.entry)];
      return rows.length ? '<h2>' + fmt(ds[i], {weekday:'long', day:'numeric', month:'short'}) + '</h2>' +
        rows.map(e => card(e, whenLabel(e))).join('') : '';
    }).join('') || '<p>No dated entries in this period.</p>';
  }
  const board = $('board');
  board.style.setProperty('--days', ds.length);
  const pieces = groups.flatMap(g => g.timed);
  const begin = pieces.reduce((h, p) => Math.min(h, Math.floor(p.from / 60)), 8);
  const end = pieces.reduce((h, p) => Math.max(h, Math.ceil(p.to / 60)), 19);
  const heads = ds.map(d => '<div class="day-head' + (ymd(d) === ymd(now) ? ' current' : '') + '">' +
    fmt(d, { weekday: 'short' }) + ' <b>' + d.getDate() + '</b></div>').join('');
  const lane = (label, key, caption) => '<div class="row"><div class="axis lane">' + label + '</div>' +
    groups.map(g => '<div class="cell">' + g[key].map(e => card(e, caption(e))).join('') + '</div>').join('') + '</div>';
  const allDay = lane('All day', 'allDay', e => names[kindOf(e)]);
  const tasks = lane('Tasks', 'tasks', e => relationLabel(e) + (e.allDay ? '' : ' ' + hm(new Date(e.start))));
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
      const caption = (kindOf(p.entry) === 'landscape' ? 'Landscape · ' : '') + (p.from === 0 && ymd(new Date(p.entry.start)) !== ymd(ds[i]) ? 'Continues' : hm(new Date(p.entry.start)));
      return card(p.entry, caption, style + (p.short ? ';--meta-display:none' : ''));
    }).join('');
    const clock = now.getHours() + now.getMinutes() / 60;
    const line = ymd(ds[i]) === ymd(now) && begin <= clock && clock < end ?
      '<span class="now" style="top:calc(' + (clock - begin) + ' * var(--hour))"></span>' : '';
    return '<div class="track">' + blocks + line + '</div>';
  }).join('');
  board.innerHTML = '<div class="row heads"><div class="axis">Local</div>' + heads + '</div>' + allDay + tasks +
    '<div class="row timeline"><div class="axis hours">' + hours + '</div>' + timeline + '</div>';
  const loose = entries.filter(e => !e.start);
  $('loose').hidden = !loose.length;
  $('loose-list').innerHTML = loose.map(e => card(e, (names[kindOf(e)] || 'Entry') + ' · ' + whenLabel(e))).join('');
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
    ['Source', kindOf(e) === 'follow-up' ? 'Waiting For' : e.source?.google ? 'Google Calendar' : e.legacy ? 'Legacy Chronos' : 'Calendar.md']);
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
    ['mnemo', 'Vault calendar', 'Available', 'Unavailable'],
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
  $('notice').textContent = refresh ? 'Refreshing the view…' : 'Loading calendar…';
  let error;
  if (refresh) {
    try {
      const result = await request('/api/view/refresh', 'POST');
      if (result.ok === false || result.error) throw new Error(result.error || 'View could not be rebuilt');
      state.viewRefreshedAt = new Date().toISOString();
    }
    catch (e) { error = 'Refresh failed · ' + e.message; }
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
  calendar();
  connections();
  const messages = [error, ...failures].filter(Boolean);
  for (const s of sources) {
    const info = state.lookups[s];
    if (info?.enabled && info.error) messages.push(names[s] + ' · ' + info.error);
  }
  $('notice').textContent = messages.length ? messages.join(' / ') : refresh ? 'View refreshed.' : '';
  $('notice').classList.toggle('error', !!messages.length);
  $('refresh').disabled = false;
  state.busy = false;
  if ($('details').open) {
    if (state.entries.some(e => e.id === $('details').dataset.entry)) details($('details').dataset.entry);
    else $('details').close();
  }
  if (refresh && messages.length) throw new Error(messages.join(' / '));
}

function route() {
  if ($('details').open) $('details').close();
  const settings = location.hash === '#connections';
  $('connections').hidden = !settings;
  $('calendar').hidden = settings;
  const active = location.hash === '#agenda' ? 'agenda' : 'calendar';
  for (const name of ['calendar','agenda']) {
    if (!settings && active === name) $(name + '-link').setAttribute('aria-current','page');
    else $(name + '-link').removeAttribute('aria-current');
  }
  calendar();
  document.title = 'Chronos · ' + (settings ? 'Connections' : $(active + '-link').textContent);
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
  if (button.dataset.view) state.view = button.dataset.view;
  else if (button.id === 'today') state.anchor = new Date();
  else if (['prev', 'next'].includes(button.id)) state.anchor = addDaysLocal(state.anchor, (button.id === 'next' ? 1 : -1) * (state.view === 'week' ? 7 : 1));
  else return;
  calendar();
});
mobile.addEventListener('change', () => { state.view = mobile.matches ? 'day' : 'week'; calendar(); });
window.addEventListener('hashchange', route);
route();
controls();
calendar();
load(false);
