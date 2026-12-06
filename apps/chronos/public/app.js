import { ymd, hm, parseYmd, addDaysLocal, weekStart, isoLocal, dayPiece, columns } from './layout.js';

const $ = (s) => document.querySelector(s);
const H = 48; // px per hour
const narrow = () => matchMedia('(max-width: 700px)').matches;

const state = {
  view: localStorage.getItem('chronos.view') || (narrow() ? 'day' : 'week'),
  anchor: new Date(),
  filter: localStorage.getItem('chronos.filter') || '',
  entries: [],
  projects: [],
  editing: null,
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `failed (${res.status})`);
  return data;
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 4000);
}

function days() {
  if (state.view === 'day') return [new Date(state.anchor.getFullYear(), state.anchor.getMonth(), state.anchor.getDate())];
  const s = weekStart(state.anchor);
  return Array.from({ length: 7 }, (_, i) => addDaysLocal(s, i));
}

async function load() {
  const ds = days();
  const from = ymd(ds[0]), to = ymd(addDaysLocal(ds[ds.length - 1], 1));
  // One day of margin on each side so entries crossing midnight in other time zones still show.
  const { entries } = await api(`/api/entries?from=${ymd(addDaysLocal(ds[0], -1))}&to=${ymd(addDaysLocal(parseYmd(to), 1))}`);
  state.entries = entries;
  render();
}

async function loadProjects() {
  const { projects } = await api('/api/projects');
  state.projects = projects;
  const sel = $('#filter');
  const cur = state.filter;
  sel.innerHTML = '<option value="">All projects</option>' + projects.map((p) =>
    `<option value="${esc(p.name)}">${p.kind === 'project' ? ' ' : ''}${esc(p.name)}</option>`).join('');
  sel.value = projects.some((p) => p.name === cur) ? cur : '';
  $('#projects').innerHTML = projects.map((p) => `<option value="${esc(p.name)}">${esc(p.area || (p.kind === 'area' ? 'Area' : ''))}</option>`).join('');
}

// An entry matches the filter when it carries that project, or a project of that area.
function matches(e) {
  if (!state.filter) return true;
  if (e.project === state.filter) return true;
  return state.projects.some((p) => p.name === e.project && p.area === state.filter);
}

const fmtLabel = (ds) => {
  const o = { day: 'numeric', month: 'short' };
  if (ds.length === 1) return ds[0].toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const a = ds[0], b = ds[ds.length - 1];
  return `${a.toLocaleDateString('en-GB', o)} – ${b.toLocaleDateString('en-GB', { ...o, year: 'numeric' })}`;
};

function render() {
  const ds = days();
  const today = ymd(new Date());
  $('#label').textContent = fmtLabel(ds);
  document.querySelectorAll('#views .btn').forEach((b) => b.classList.toggle('on', b.dataset.view === state.view));
  const cal = $('#cal');
  cal.style.setProperty('--days', ds.length);
  cal.style.setProperty('--h', H + 'px');

  const heads = '<div></div>' + ds.map((d) => `<div class="${ymd(d) === today ? 'today' : ''}">${d.toLocaleDateString('en-GB', { weekday: 'short' })}<b>${d.getDate()}</b></div>`).join('');

  const chip = (e) => `<div class="chip ${e.project ? 'proj' : ''} ${e.kind === 'action' ? 'act' : ''} ${matches(e) ? '' : 'dim'}" data-id="${e.id}" title="${esc(e.title)}"><div class="t">${esc(e.title)}</div>${e.project ? `<div class="m pj">${esc(e.project)}</div>` : ''}</div>`;
  const alldays = '<div class="gut">all day</div>' + ds.map((d) => {
    const k = ymd(d);
    return `<div class="cell">${state.entries.filter((e) => e.allDay && e.start <= k && e.end > k).map(chip).join('')}</div>`;
  }).join('');

  const hours = '<div class="hours">' + Array.from({ length: 24 }, (_, h) => `<div>${h ? String(h).padStart(2, '0') + ':00' : ''}</div>`).join('') + '</div>';
  const cols = ds.map((d) => {
    const pieces = columns(state.entries.filter((e) => !e.allDay).map((e) => { const p = dayPiece(e, d); return p && { ...p, e }; }).filter(Boolean));
    const evs = pieces.map((p) => {
      const top = (p.from / 60) * H, height = Math.max(((p.to - p.from) / 60) * H - 2, 18);
      const w = 100 / p.cols;
      const e = p.e, s = new Date(e.start), en = new Date(e.end);
      const meta = [`${hm(s)}–${hm(en)}`, e.location].filter(Boolean).join(' · ');
      return `<div class="ev ${e.project ? 'proj' : ''} ${e.kind === 'action' ? 'act' : ''} ${matches(e) ? '' : 'dim'}" data-id="${e.id}" style="top:${top}px;height:${height}px;left:calc(${p.col * w}% + 2px);width:calc(${w}% - 4px)" title="${esc(e.title)}">
        <div class="t">${esc(e.title)}</div><div class="m">${esc(meta)}</div>${e.project ? `<div class="m pj">${esc(e.project)}</div>` : ''}</div>`;
    }).join('');
    const isToday = ymd(d) === today;
    const now = new Date();
    const nowLine = isToday ? `<div class="now" style="top:${((now.getHours() * 60 + now.getMinutes()) / 60) * H}px"></div>` : '';
    return `<div class="col ${isToday ? 'today' : ''}" data-day="${ymd(d)}" style="height:${24 * H}px">${evs}${nowLine}</div>`;
  }).join('');

  const keep = cal.querySelector('.scroll')?.scrollTop;
  cal.innerHTML = `<div class="heads">${heads}</div><div class="alldays">${alldays}</div><div class="scroll"><div class="grid">${hours}${cols}</div></div>`;
  const sc = cal.querySelector('.scroll');
  sc.scrollTop = keep ?? (7.5 * H);
}

/* ---------- the dialog ---------- */
const form = $('#form');
function openDialog(entry, preset = {}) {
  state.editing = entry;
  const f = form.elements;
  const now = new Date();
  let s, e;
  if (entry) {
    if (entry.allDay) { s = parseYmd(entry.start); e = addDaysLocal(parseYmd(entry.end), -1); }
    else { s = new Date(entry.start); e = new Date(entry.end); }
  } else {
    s = preset.start || new Date(state.anchor.getFullYear(), state.anchor.getMonth(), state.anchor.getDate(), now.getHours() + 1, 0);
    e = new Date(s.getTime() + 3600_000);
  }
  f.title.value = entry?.title || '';
  f.allDay.checked = !!entry?.allDay;
  f.startDate.value = ymd(s); f.endDate.value = ymd(e);
  f.startTime.value = entry?.allDay ? '09:00' : hm(s); f.endTime.value = entry?.allDay ? '10:00' : hm(e);
  f.project.value = entry?.project ?? (preset.project || '');
  f.kind.value = entry?.kind || 'landscape';
  f.location.value = entry?.location || '';
  f.notes.value = entry?.notes || '';
  f.guests.value = (entry?.guests || []).join(', ');
  $('#src').textContent = entry?.source?.google ? 'Imported from Google Calendar' : '';
  $('#err').textContent = '';
  $('#del').style.visibility = entry ? 'visible' : 'hidden';
  syncAllDay();
  $('#dlg').showModal();
  if (!entry) f.title.focus();
}
function syncAllDay() {
  const all = form.elements.allDay.checked;
  form.elements.startTime.hidden = all; form.elements.endTime.hidden = all;
}
form.elements.allDay.addEventListener('change', syncAllDay);
form.elements.startDate.addEventListener('change', () => {
  const f = form.elements;
  if (f.endDate.value < f.startDate.value) f.endDate.value = f.startDate.value;
});

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = form.elements;
  const allDay = f.allDay.checked;
  const body = {
    title: f.title.value,
    allDay,
    start: allDay ? f.startDate.value : isoLocal(f.startDate.value, f.startTime.value),
    end: allDay ? ymd(addDaysLocal(parseYmd(f.endDate.value), 1)) : isoLocal(f.endDate.value, f.endTime.value),
    project: f.project.value,
    kind: f.kind.value,
    location: f.location.value,
    notes: f.notes.value,
    guests: f.guests.value.split(/[,;\s]+/).filter(Boolean),
  };
  try {
    if (state.editing) await api(`/api/entries/${state.editing.id}`, { method: 'PATCH', body });
    else await api('/api/entries', { method: 'POST', body });
    $('#dlg').close();
    await Promise.all([load(), body.project && !state.projects.some((p) => p.name === body.project) ? loadProjects() : null]);
  } catch (e) { $('#err').textContent = e.message; }
});
$('#cancel').addEventListener('click', () => $('#dlg').close());
$('#del').addEventListener('click', async () => {
  if (!state.editing || !confirm(`Delete "${state.editing.title}"?`)) return;
  await api(`/api/entries/${state.editing.id}`, { method: 'DELETE' });
  $('#dlg').close();
  load();
});

/* ---------- wiring ---------- */
$('#cal').addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-id]');
  if (el) return openDialog(state.entries.find((e) => e.id === el.dataset.id));
  const col = ev.target.closest('.col');
  if (col && ev.target === col) {
    const mins = Math.floor((ev.offsetY / H) * 2) * 30; // half-hour steps
    const d = parseYmd(col.dataset.day);
    d.setMinutes(mins);
    openDialog(null, { start: d, project: state.filter });
  }
});
const step = (dir) => { state.anchor = addDaysLocal(state.anchor, dir * (state.view === 'day' ? 1 : 7)); load(); };
$('#prev').addEventListener('click', () => step(-1));
$('#next').addEventListener('click', () => step(1));
$('#today').addEventListener('click', () => { state.anchor = new Date(); load(); });
$('#add').addEventListener('click', () => openDialog(null, { project: state.filter }));
document.querySelectorAll('#views .btn').forEach((b) => b.addEventListener('click', () => {
  state.view = b.dataset.view; localStorage.setItem('chronos.view', state.view); load();
}));
$('#filter').addEventListener('change', (e) => { state.filter = e.target.value; localStorage.setItem('chronos.filter', state.filter); render(); });
$('#more').addEventListener('click', (e) => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; });
document.addEventListener('click', (e) => { if (!e.target.closest('#menu')) $('#menu').hidden = true; });
$('#import').addEventListener('click', async () => {
  $('#menu').hidden = true;
  toast('Importing from Google Calendar …');
  try {
    const r = await api('/api/import/google', { method: 'POST', body: {} });
    toast(`Google: ${r.added} new, ${r.updated} refreshed${r.skipped ? `, ${r.skipped} skipped` : ''}`);
    load();
  } catch (e) { toast(e.message); }
});
document.addEventListener('keydown', (e) => {
  if ($('#dlg').open || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
  if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === 'ArrowRight') step(1);
  else if (e.key === 't') { state.anchor = new Date(); load(); }
  else if (e.key === 'n') { e.preventDefault(); openDialog(null, { project: state.filter }); }
});
setInterval(() => { if (!$('#dlg').open) load(); }, 60_000);

loadProjects().catch(() => {}).finally(load);
