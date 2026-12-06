// Atlas UI: four views over the registry (what Florian records) and live state (what the machine reports).
import { CAPABILITIES, connectionUp, providers, isMet, unmetRequired, installState, uniqueId, sortedApps, isSelfApp, kindOf } from './model.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let reg = null;   // registry
let live = { devices: [], repos: [], checks: {}, probes: {} };
const ui = { repoFilter: '' };

/* ---------- Data ---------- */

async function load(refresh = false) {
  const res = await fetch('/api/state' + (refresh ? '?refresh=1' : ''));
  if (!res.ok) throw new Error('state ' + res.status);
  ({ registry: reg, live } = await res.json());
  const hm = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const s = live.sync || {};
  const sync = s.mode === 'git'
    ? (s.error ? `<span class="danger-text" title="${esc(s.error)}">data-atlas: not synced</span>` : `data-atlas${s.synced ? ' · synced ' + hm(s.synced) : ''}`)
    : `<span class="danger-text" title="${esc(s.error || '')}">local only</span>`;
  $('#checked').innerHTML = `checked ${hm(live.at)}<br>${sync}`;
  render();
}

async function save(message) {
  const res = await fetch('/api/registry', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Atlas-Message': message || '' }, body: JSON.stringify(reg) });
  if (!res.ok) { toast('Could not save: ' + (await res.text()), true); return load(); }
  render();
  if (message) toast(message);
  load().catch(() => {});
}

/* ---------- Helpers ---------- */

const checks = () => live.checks || {};
const appById = (id) => reg.apps.find((a) => a.id === id);
const deviceName = (id) => reg.deviceNames?.[id] || live.devices.find((d) => d.id === id)?.hostname || id;
const knownDevices = () => {
  const ids = new Set(live.devices.map((d) => d.id));
  const extra = reg.apps.flatMap((a) => (a.installs || []).map((i) => i.device)).filter((id) => !ids.has(id));
  return [...live.devices, ...[...new Set(extra)].map((id) => ({ id, hostname: id, os: '', online: false, missing: true }))];
};

function toast(text, bad = false) {
  const t = $('#toast');
  t.textContent = text; t.hidden = false; t.classList.toggle('ui-danger', bad);
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 3000);
}

function ago(iso) {
  if (!iso) return '';
  const m = (Date.now() - new Date(iso)) / 60000;
  if (m < 60) return `${Math.max(1, Math.round(m))} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}

function capChip(cap, required) {
  const met = isMet(cap, reg, checks());
  const by = providers(cap, reg, checks()).map((c) => c.name).join(' or ');
  const cls = met ? (required ? 'ok' : 'optional') : (required ? 'danger' : 'off');
  const title = met ? `${CAPABILITIES[cap] || cap}: ${by}` : `${CAPABILITIES[cap] || cap}: no working connection`;
  return `<span class="ui-chip ${TONE[cls]}" title="${esc(title)}">${esc(cap)}${required ? '' : '?'}</span>`;
}

// Atlas's meanings onto lib-ui's colours: met or up = Sea, optional = Lilac, unmet = Soft Red, without = off.
const TONE = { ok: 'ui-sea', optional: 'ui-lilac', danger: 'ui-danger', off: 'ui-off', '': '' };
const STATE_CHIP = { up: 'ok', down: 'danger', blocked: 'danger', recorded: '', unknown: 'off' };

function installRow(app, i, label, extra = '') {
  const st = installState(app, i, reg, checks(), live.probes);
  return `<div class="install">
    <span>${esc(label)}</span>
    <span class="row">
      <span class="ui-chip ${TONE[STATE_CHIP[st]]}">${st}</span>
      ${i.url && st === 'up' ? `<a class="open" href="${esc(i.url)}" target="_blank" rel="noopener">Open</a>` : ''}${extra}
    </span></div>`;
}

/* ---------- Views ---------- */

const views = {
  apps() {
    const tiles = sortedApps(reg.apps).map((app, n) => {
      const unmet = unmetRequired(app, reg, checks());
      const me = isSelfApp(app);
      const here = live.devices.find((d) => d.self)?.id;
      const installs = (app.installs || []).map((i) => installRow(app, i, deviceName(i.device),
        me && i.device === here
          ? '<span class="ui-label" title="Atlas can’t remove itself from the device it runs on">running here</span>'
          : `<button class="ui-quiet ui-small icon" title="Take off this device" data-uninstall="${esc(app.id)}" data-device="${esc(i.device)}">×</button>`)).join('')
        || '<div class="card-about">Not on any device yet.</div>';
      return `
        <article class="ui-card card ${unmet.length ? 'alert' : ''} ${me ? 'self' : ''}">
          <div class="card-head">
            <div class="app-mark"><img src="/api/icon/${esc(app.id)}" alt="" onerror="this.onerror=null;this.src='app-icon.svg'"></div>
            <div class="grow"><div class="card-title"><span class="num">${n + 1}</span>${esc(app.name)}${me ? ' <span class="ui-label">this workspace</span>' : ''}</div><div class="card-about">${esc(app.about)}</div></div>
            <button class="ui-quiet ui-small" data-edit-app="${esc(app.id)}">Edit</button>
          </div>
          <div><div class="ui-label">Needs</div><div class="row">
            ${(app.requires || []).map((c) => capChip(c, true)).join('')}
            ${(app.optional || []).map((c) => capChip(c, false)).join('')}
            ${(app.requires || []).length + (app.optional || []).length ? '' : '<span class="ui-chip">nothing</span>'}
          </div></div>
          <div><div class="ui-label">Runs on</div><div class="installs">${installs}</div></div>
          ${unmet.length ? `<div class="card-about danger-text">Won't start: no working connection for ${unmet.map((c) => esc((CAPABILITIES[c] || c).toLowerCase())).join(', ')}.</div>` : ''}
          <div class="row foot">
            <button class="ui-small" data-install-app="${esc(app.id)}">Install on device</button>
            ${app.repo ? `<a class="repo" href="https://github.com/${esc(app.repo)}" target="_blank" rel="noopener">${esc(app.repo)}</a>` : ''}
          </div>
        </article>`;
    }).join('');
    return `
      <header class="view">
        <div><h1>Apps</h1><p class="sub">Each app needs capabilities, not providers. <span class="ui-chip ui-sea">met</span> <span class="ui-chip ui-lilac">optional?</span> <span class="ui-chip ui-danger">unmet</span></p></div>
        <div class="row"><button class="ui-quiet" data-add-app>Add app</button><button class="ui-primary" data-install-app="">Install on device</button></div>
      </header>
      <div class="grid">${tiles}</div>`;
  },

  devices() {
    const cards = knownDevices().map((dev) => {
      const apps = reg.apps.filter((a) => (a.installs || []).some((i) => i.device === dev.id));
      const list = apps.map((a) => installRow(a, a.installs.find((x) => x.device === dev.id), a.name)).join('')
        || '<div class="card-about">No apps yet.</div>';
      const status = dev.missing ? 'not in Tailscale' : dev.online ? 'online' : 'offline';
      return `
        <article class="ui-card card">
          <div class="card-head">
            <div class="grow"><div class="card-title">${esc(deviceName(dev.id))}${dev.self ? ' <span class="ui-label">this one</span>' : ''}</div>
              <div class="card-about">${esc(dev.os || '')}${dev.lastSeen && !dev.online ? ' · seen ' + esc(ago(dev.lastSeen)) : ''}</div></div>
            <span class="status ${dev.online ? 'online' : 'offline'}">${status}</span>
          </div>
          <div class="ui-label">${esc(dev.dns || dev.id)}${dev.ip ? ' · ' + esc(dev.ip) : ''}${reg.deviceSsh?.[dev.id] ? ' · ssh ' + esc(reg.deviceSsh[dev.id]) : ''}</div>
          <div><div class="ui-label">Installed</div><div class="installs">${list}</div></div>
          <div class="row foot">
            <button class="ui-small" data-install-device="${esc(dev.id)}">Install an app here</button>
            <button class="ui-quiet ui-small" data-rename-device="${esc(dev.id)}">Edit</button>
          </div>
        </article>`;
    }).join('');
    const ts = checks().tailscale === false ? '<p class="sub danger-text">Tailscale is not running on this machine, so devices can\'t be listed.</p>' : '';
    return `
      <header class="view">
        <div><h1>Devices</h1><p class="sub">Every machine in your Tailscale network, live.</p>${ts}</div>
      </header>
      <div class="grid">${cards}</div>`;
  },

  connections() {
    const rows = reg.connections.map((c) => {
      const up = connectionUp(c, checks());
      const checked = !!c.check && c.check in checks();
      const users = reg.apps.filter((a) => (a.requires || []).includes(c.provides) || (a.optional || []).includes(c.provides));
      const statusText = checked ? (up ? 'connected' : 'not working') : (up ? 'connected' : 'off');
      return `
        <tr>
          <td><strong>${esc(c.name)}</strong><div class="card-about">${esc(c.note || '')}</div></td>
          <td><span class="ui-chip">${esc(c.provides)}</span><div class="card-about">${esc(CAPABILITIES[c.provides] || '')}</div></td>
          <td><span class="status ${up ? 'connected' : 'broken'}">${statusText}</span><div class="card-about">${checked ? 'checked live' : 'recorded by you'}</div></td>
          <td><div class="row">${users.length ? users.map((a) => `<span class="ui-chip ${(a.requires || []).includes(c.provides) ? '' : 'ui-lilac'}">${esc(a.name)}</span>`).join('') : '<span class="card-about">none</span>'}</div></td>
          <td>${credentialCell(c)}</td>
          <td class="right"><div class="row end">
            ${kindOf(c) !== 'none' && live.secrets?.available ? `<button class="ui-quiet ui-small" data-cred="${esc(c.id)}">Credential</button>` : ''}
            ${c.secret ? `<button class="ui-quiet ui-small" data-handover="${esc(c.id)}">Devices</button>` : ''}
            ${checked || c.secret ? '' : `<button class="ui-quiet ui-small" data-toggle-conn="${esc(c.id)}">${up ? 'Mark off' : 'Mark connected'}</button>`}
            <button class="ui-quiet ui-small" data-edit-conn="${esc(c.id)}">Edit</button>
          </div></td>
        </tr>`;
    }).join('');
    return `
      <header class="view">
        <div><h1>Connections</h1><p class="sub">Accounts and services. Each provides one capability; apps take whichever provider works. Credentials are stored encrypted in data-atlas and handed to the devices that need them.</p>${live.secrets && !live.secrets.available ? `<p class="sub danger-text">Credentials are off: ${esc(live.secrets.reason)}</p>` : ''}</div>
        <button class="ui-primary" data-add-conn>Add connection</button>
      </header>
      <table>
        <thead><tr><th>Connection</th><th>Provides</th><th>Status</th><th>Used by</th><th>Credential</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  },

  registry() {
    const places = reg.places.map((p, i) => `
      <tr><td class="mono">${esc(p.name)}</td><td><span class="ui-chip">${esc(p.kind)}</span></td><td>${esc(p.where)}</td><td>${esc(p.truth)}</td>
      <td class="right"><button class="ui-quiet ui-small" data-edit-place="${i}">Edit</button></td></tr>`).join('');
    const f = ui.repoFilter.toLowerCase();
    const repos = live.repos.filter((r) => !f || r.name.toLowerCase().includes(f) || (reg.repoNotes?.[r.name] || '').toLowerCase().includes(f));
    const repoRows = repos.map((r) => `
      <tr><td class="mono"><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.name)}</a></td>
      <td>${r.private ? '<span class="ui-chip">private</span>' : '<span class="ui-chip ui-lilac">public</span>'}</td>
      <td class="muted">${esc(ago(r.pushedAt))}</td>
      <td>${esc(reg.repoNotes?.[r.name] || r.description || '')}</td>
      <td class="right"><button class="ui-quiet ui-small" data-note-repo="${esc(r.name)}">Note</button></td></tr>`).join('');
    return `
      <header class="view">
        <div><h1>Registry</h1><p class="sub">Every ground-truth place, and what it is the truth for.</p></div>
        <button class="ui-primary" data-add-place>Add place</button>
      </header>
      <h2>Places</h2>
      <table><thead><tr><th>Place</th><th>Kind</th><th>Where</th><th>Ground truth for</th><th></th></tr></thead><tbody>${places}</tbody></table>
      <div class="section-head"><h2>Repos <span class="ui-label">${live.repos.length} on GitHub, live</span></h2>
        <input id="repo-filter" placeholder="Filter repos" value="${esc(ui.repoFilter)}"></div>
      <table><thead><tr><th>Repo</th><th>Visibility</th><th>Last push</th><th>Ground truth for</th><th></th></tr></thead><tbody>${repoRows || '<tr><td colspan="5" class="muted">No repos (is gh logged in?)</td></tr>'}</tbody></table>`;
  },
};

/* ---------- Render ---------- */

function currentView() {
  const name = location.hash.slice(1);
  return views[name] ? name : 'apps';
}

function render() {
  if (!reg) return;
  const view = currentView();
  const focused = document.activeElement?.id;
  const scroll = $('#view').scrollTop;
  $('#view').innerHTML = views[view]();
  $('#view').scrollTop = scroll;
  document.querySelectorAll('.rail nav a').forEach((a) => a.classList.toggle('on', a.dataset.view === view));
  if (focused === 'repo-filter') { const el = $('#repo-filter'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
}
window.addEventListener('hashchange', () => { $('#view').scrollTop = 0; render(); });

/* ---------- Dialog ---------- */

const dlg = $('#dlg');
const dlgForm = $('form', dlg);
let dlgHandlers = null;

function field(f) {
  const v = f.value ?? '';
  if (f.type === 'select') {
    return `<label>${esc(f.label)} <select name="${f.name}">${f.options.map(([val, text]) => `<option value="${esc(val)}" ${val === v ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;
  }
  if (f.type === 'caps') {
    return `<fieldset><legend>${esc(f.label)}</legend><div class="row">${Object.keys(CAPABILITIES).map((cap) =>
      `<label class="tick"><input type="checkbox" name="${f.name}" value="${cap}" ${v.includes(cap) ? 'checked' : ''}> ${cap}</label>`).join('')}</div></fieldset>`;
  }
  if (f.type === 'html') return `<div id="${f.name}"></div>`;
  return `<label>${esc(f.label)} <input name="${f.name}" type="${f.type === 'password' ? 'password' : 'text'}" autocomplete="off" value="${esc(v)}" ${f.required ? 'required' : ''} placeholder="${esc(f.placeholder || '')}"></label>`;
}

function values(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') { (out[el.name] ||= []); if (el.checked) out[el.name].push(el.value); }
    else out[el.name] = el.value.trim();
  }
  return out;
}

function openDialog({ title, fields, okText = 'Save', onSave, onDelete, onChange }) {
  $('#dlg-title').textContent = title;
  $('#dlg-body').innerHTML = fields.map(field).join('');
  $('#dlg-ok').textContent = okText;
  $('#dlg-ok').disabled = false;
  $('#dlg-delete').hidden = !onDelete;
  dlgHandlers = { onSave, onDelete, onChange };
  dlg.returnValue = '';
  dlg.showModal();
  onChange?.(values(dlgForm), dlgForm, null);
}

dlgForm.addEventListener('change', (e) => dlgHandlers?.onChange?.(values(dlgForm), dlgForm, e.target));
dlg.addEventListener('close', () => {
  const h = dlgHandlers; dlgHandlers = null;
  if (!h) return;
  if (dlg.returnValue === 'ok') h.onSave?.(values(dlgForm));
  if (dlg.returnValue === 'delete') h.onDelete?.();
});

/* ---------- Flows ---------- */

function editApp(app) {
  const isNew = !app;
  app ||= { name: '', about: '', repo: '', requires: [], optional: [], installs: [] };
  const repoOptions = [['', '(none)'], ...live.repos.map((r) => [r.name, r.name])];
  if (app.repo && !repoOptions.some(([v]) => v === app.repo)) repoOptions.push([app.repo, app.repo]);
  openDialog({
    title: isNew ? 'Add app' : `Edit ${app.name}`,
    fields: [
      { name: 'name', label: 'Name', value: app.name, required: true },
      { name: 'about', label: 'What it is', value: app.about },
      { name: 'repo', label: 'Repo', type: 'select', options: repoOptions, value: app.repo },
      { name: 'requires', label: 'Requires', type: 'caps', value: app.requires || [] },
      { name: 'optional', label: 'Uses if there', type: 'caps', value: app.optional || [] },
    ],
    onSave(v) {
      if (!v.name) return;
      const optional = (v.optional || []).filter((c) => !(v.requires || []).includes(c));
      Object.assign(app, { name: v.name, about: v.about, repo: v.repo, requires: v.requires || [], optional });
      if (isNew) { app.id = uniqueId(v.name, reg.apps.map((a) => a.id)); reg.apps.push(app); }
      save(isNew ? `${app.name} added` : 'Saved');
    },
    onDelete: isNew || isSelfApp(app) ? null : () => {
      if (!confirm(`Remove ${app.name} from Atlas? The repo is not touched.`)) return;
      reg.apps = reg.apps.filter((a) => a !== app); save(`${app.name} removed`);
    },
  });
}

// The install dialog asks the server whether Atlas can install the app there itself (repo with atlas.json,
// device with an SSH target, Linux). If so, "Install" runs it over SSH; otherwise it records where the app runs.
const plans = new Map();
async function planFor(app, device) {
  const key = `${app}@${device}`;
  if (!plans.has(key)) plans.set(key, fetch(`/api/plan?app=${encodeURIComponent(app)}&device=${encodeURIComponent(device)}`).then((r) => r.json()).catch(() => ({ installable: false, reason: 'Atlas did not answer' })));
  return plans.get(key);
}

function install(appId, deviceId) {
  const devices = knownDevices();
  const firstApp = appId || reg.apps.find((a) => !(a.installs || []).some((i) => i.device === deviceId))?.id || reg.apps[0]?.id;
  if (!firstApp) return toast('Add an app first');
  plans.clear();
  let plan = null;
  openDialog({
    title: 'Install on device',
    okText: 'Install',
    fields: [
      { name: 'app', label: 'App', type: 'select', options: sortedApps(reg.apps).map((a, n) => [a.id, `${n + 1} · ${a.name}`]), value: firstApp },
      { name: 'device', label: 'Device', type: 'select', options: devices.map((d) => [d.id, deviceName(d.id)]), value: deviceId || devices.find((d) => d.self)?.id || devices[0]?.id },
      { name: 'port', label: 'Port on the device', placeholder: 'from the app\'s atlas.json' },
      { name: 'url', label: 'Where it answers (optional)', placeholder: 'http://127.0.0.1:4500/' },
      { name: 'install-check', type: 'html' },
    ],
    onChange(v, form, target) {
      const app = appById(v.app);
      const existing = (app.installs || []).find((i) => i.device === v.device);
      if (target?.name !== 'url') form.elements.url.value = existing?.url || '';
      if (target?.name !== 'port') form.elements.port.value = existing?.port || '';
      plan = null;
      const showPlan = (p) => {
        if (dlgForm.elements.app?.value !== v.app || dlgForm.elements.device?.value !== v.device) return;
        plan = p;
        const how = p.installable
          ? `<div class="card-about">Atlas installs it over SSH (<span class="mono">${esc(p.target)}</span>): clone, set up, start as a service, publish on the tailnet, check it answers.</div>`
          : `<div class="card-about">Atlas can't install it there itself (${esc(p.reason)}), so it records where the app runs.</div>`;
        $('#plan-line').innerHTML = how;
        form.elements.url.closest('label').hidden = !!p.installable;
        form.elements.port.closest('label').hidden = !p.installable;
        if (p.installable && !form.elements.port.value) form.elements.port.value = p.manifest.port;
        $('#dlg-ok').textContent = p.installable ? 'Install' : 'Record';
      };
      form.elements.port.closest('label').hidden = true;
      planFor(v.app, v.device).then(showPlan);
      const lines = [];
      let ok = true;
      for (const cap of app.requires || []) {
        const met = isMet(cap, reg, checks()); if (!met) ok = false;
        const by = providers(cap, reg, checks()).map((c) => c.name).join(' or ');
        lines.push(`<div class="line"><span>${esc(CAPABILITIES[cap] || cap)}</span><span class="ui-chip ${met ? 'ui-sea' : 'ui-danger'}">${met ? esc(by) : 'missing'}</span></div>`);
      }
      for (const cap of app.optional || []) {
        const met = isMet(cap, reg, checks());
        lines.push(`<div class="line"><span>${esc(CAPABILITIES[cap] || cap)} <span class="card-about">optional</span></span><span class="ui-chip ${met ? 'ui-lilac' : 'ui-off'}">${met ? 'available' : 'without'}</span></div>`);
      }
      if (!lines.length) lines.push('<div class="card-about">Needs no connections.</div>');
      if (existing) lines.push(`<div class="card-about">Already on ${esc(deviceName(v.device))}; this updates it.</div>`);
      lines.push('<div id="plan-line"><div class="card-about">Checking whether Atlas can install it there…</div></div>');
      $('#install-check').innerHTML = `<div class="check">${lines.join('')}</div>`;
      $('#dlg-ok').disabled = !ok;
    },
    onSave(v) {
      const app = appById(v.app);
      if (plan?.installable) {
        fetch('/api/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app: v.app, device: v.device, port: Number(v.port) || undefined }) })
          .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error); showJob(j.job, `Installing ${app.name} on ${deviceName(v.device)}`); })
          .catch((e) => toast('Could not install: ' + e.message, true));
        return;
      }
      app.installs ||= [];
      const existing = app.installs.find((i) => i.device === v.device);
      if (existing) existing.url = v.url; else app.installs.push({ device: v.device, url: v.url });
      save(`${app.name} recorded on ${v.device}`);
    },
  });
}

// Follows an install or removal running on a device, line by line.
function showJob(id, title) {
  openDialog({ title, okText: 'Close', fields: [{ name: 'job-log', type: 'html' }], onSave() {} });
  $('#dlg-ok').disabled = true;
  $('#job-log').innerHTML = '<pre class="log">starting…</pre>';
  const tick = async () => {
    let job;
    try { job = await (await fetch('/api/jobs/' + id)).json(); } catch { return setTimeout(tick, 2000); }
    const pre = $('#job-log pre');
    if (!pre) return; // dialog closed
    pre.textContent = job.lines.join('\n') || 'starting…';
    pre.scrollTop = pre.scrollHeight;
    if (job.state === 'running') return setTimeout(tick, 1200);
    $('#dlg-ok').disabled = false;
    $('#job-log').insertAdjacentHTML('beforeend', job.state === 'done'
      ? '<div class="check"><span class="ui-chip ui-sea">done</span></div>'
      : `<div class="check"><span class="ui-chip ui-danger">failed</span> <span class="card-about">${esc(job.error || '')}</span></div>`);
    load().catch(() => {});
  };
  tick();
}

function credentialCell(c) {
  if (kindOf(c) === 'none') return '<span class="card-about">none needed</span>';
  if (!c.secret) return '<span class="ui-chip ui-off">not stored</span>';
  const on = (c.handedTo || []).map((d) => esc(deviceName(d))).join(', ');
  return `<span class="ui-chip ui-sea">stored</span><div class="card-about">${on ? 'on ' + on : 'on no device yet'}</div>`;
}

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}

// Store a credential: paste a key, take a key from the brain's secrets, take over Dot's Google sign-in, or sign in.
function editCredential(conn) {
  const kind = kindOf(conn);
  const sources = kind === 'key'
    ? [['paste', 'Paste the key'], ['brain', "Take it from the brain's secrets"]]
    : [['dot', "Take over Dot's sign-in on this machine"], ['signin', 'Sign in with Google in the browser']];
  openDialog({
    title: `${conn.name}: credential`,
    okText: conn.secret ? 'Replace' : 'Store',
    fields: [
      { name: 'source', label: 'From', type: 'select', options: sources, value: sources[0][0] },
      ...(kind === 'key' ? [
        { name: 'key', label: 'API key', type: 'password', placeholder: 'sk-…' },
        { name: 'name', label: 'Name in the brain\'s secrets', placeholder: 'api_claude_music_ai' },
      ] : []),
      { name: 'cred-note', type: 'html' },
    ],
    onChange(v, form) {
      if (kind === 'key') {
        form.elements.key.closest('label').hidden = v.source !== 'paste';
        form.elements.name.closest('label').hidden = v.source !== 'brain';
      }
      $('#cred-note').innerHTML = `<div class="check"><div class="card-about">${conn.secret ? 'Replaces the stored credential. ' : ''}Stored encrypted with your age key in data-atlas; never shown again. Hand it to devices with "Devices".${v.source === 'signin' ? ' Google needs http://127.0.0.1:4700/api/conn/google/callback as an allowed redirect URI of the client.' : ''}</div></div>`;
    },
    onSave(v) {
      if (v.source === 'signin') { location.href = '/api/conn/google/start?id=' + encodeURIComponent(conn.id); return; }
      const body = v.source === 'paste' ? null : { source: v.source, name: v.name };
      (v.source === 'paste' ? post(`/api/conn/${conn.id}/key`, { key: v.key }) : post(`/api/conn/${conn.id}/import`, body))
        .then(() => { toast(`${conn.name}: credential stored`); load(); })
        .catch((e) => toast('Could not store: ' + e.message, true));
    },
    onDelete: conn.secret ? () => {
      if (!confirm(`Forget ${conn.name}? Atlas takes it back from every device and deletes the stored credential.`)) return;
      post(`/api/conn/${conn.id}/forget`).then((j) => showJob(j.job, `Forgetting ${conn.name}`)).catch((e) => toast(e.message, true));
    } : null,
  });
}

// Hand a stored credential to a device, or take it back.
function connectionDevices(conn) {
  const devices = knownDevices().filter((d) => !d.missing);
  openDialog({
    title: `${conn.name} on devices`,
    okText: 'Do it',
    fields: [
      { name: 'device', label: 'Device', type: 'select', options: devices.map((d) => [d.id, deviceName(d.id) + ((conn.handedTo || []).includes(d.id) ? ' · has it' : '')]), value: devices[0]?.id },
      { name: 'action', label: 'Action', type: 'select', options: [['handover', 'Hand over'], ['takeback', 'Take back']], value: 'handover' },
      { name: 'dev-note', type: 'html' },
    ],
    onChange(v, form, target) {
      if (target?.name === 'device' || !target) form.elements.action.value = (conn.handedTo || []).includes(v.device) ? 'takeback' : 'handover';
      const self = live.devices.find((d) => d.self)?.id;
      $('#dev-note').innerHTML = `<div class="check"><div class="card-about">${v.device === self ? 'This machine: written directly' : 'Over SSH (' + esc(reg.deviceSsh?.[v.device] || 'no SSH target yet') + ')'} into ~/.config/atlas/connections/${esc(conn.id)}.json, readable only by your user.</div></div>`;
    },
    onSave(v) {
      post(`/api/conn/${conn.id}/${v.action}`, { device: v.device })
        .then((j) => showJob(j.job, `${conn.name}: ${v.action === 'handover' ? 'handing to' : 'taking back from'} ${deviceName(v.device)}`))
        .catch((e) => toast(e.message, true));
    },
  });
}

function editConnection(conn) {
  const isNew = !conn;
  conn ||= { name: '', provides: 'llm', status: 'connected', note: '' };
  openDialog({
    title: isNew ? 'Add connection' : `Edit ${conn.name}`,
    fields: [
      { name: 'name', label: 'Name', value: conn.name, required: true },
      { name: 'provides', label: 'Provides', type: 'select', options: Object.entries(CAPABILITIES).map(([k, t]) => [k, `${k} · ${t}`]), value: conn.provides },
      { name: 'note', label: 'Note', value: conn.note },
    ],
    onSave(v) {
      if (!v.name) return;
      Object.assign(conn, { name: v.name, provides: v.provides, note: v.note });
      if (isNew) { conn.id = uniqueId(v.name, reg.connections.map((c) => c.id)); reg.connections.push(conn); }
      save(isNew ? `${conn.name} added` : 'Saved');
    },
    onDelete: isNew ? null : () => {
      if (!confirm(`Remove ${conn.name}?`)) return;
      reg.connections = reg.connections.filter((c) => c !== conn); save(`${conn.name} removed`);
    },
  });
}

function editPlace(index) {
  const isNew = index === undefined;
  const p = isNew ? { name: '', kind: 'service', where: '', truth: '' } : reg.places[index];
  openDialog({
    title: isNew ? 'Add place' : `Edit ${p.name}`,
    fields: [
      { name: 'name', label: 'Place', value: p.name, required: true },
      { name: 'kind', label: 'Kind', type: 'select', options: ['service', 'repo', 'device', 'store', 'database', 'other'].map((k) => [k, k]), value: p.kind },
      { name: 'where', label: 'Where', value: p.where },
      { name: 'truth', label: 'Ground truth for', value: p.truth },
    ],
    onSave(v) {
      if (!v.name) return;
      Object.assign(p, v);
      if (isNew) reg.places.push(p);
      save(isNew ? `${p.name} added` : 'Saved');
    },
    onDelete: isNew ? null : () => { reg.places.splice(index, 1); save(`${p.name} removed`); },
  });
}

/* ---------- Events ---------- */

document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.closest('dialog')) return;
  const d = b.dataset;
  if (d.installApp !== undefined) install(d.installApp || null, null);
  else if (d.installDevice) install(null, d.installDevice);
  else if (d.addApp !== undefined) editApp(null);
  else if (d.editApp) editApp(appById(d.editApp));
  else if (d.uninstall) {
    const app = appById(d.uninstall);
    const inst = app.installs.find((i) => i.device === d.device);
    const managed = !!inst?.managed;
    if (!confirm(managed
      ? `Remove ${app.name} from ${deviceName(d.device)}? Atlas stops its service and takes it off the tailnet; its files stay on the device.`
      : `Take ${app.name} off ${deviceName(d.device)} in Atlas? Nothing on the device changes.`)) return;
    fetch('/api/uninstall', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app: app.id, device: d.device }) })
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error);
        if (j.job) showJob(j.job, `Removing ${app.name} from ${deviceName(d.device)}`);
        else { toast(`${app.name} taken off ${deviceName(d.device)}`); load(); }
      })
      .catch((e) => toast('Could not remove: ' + e.message, true));
  } else if (d.renameDevice) {
    const id = d.renameDevice;
    openDialog({
      title: 'Edit device',
      fields: [
        { name: 'name', label: 'Name in Atlas', value: deviceName(id), required: true },
        { name: 'ssh', label: 'SSH target (host alias or user@host)', value: reg.deviceSsh?.[id] || '', placeholder: 'pi' },
      ],
      onSave(v) {
        if (!v.name) return;
        (reg.deviceNames ||= {})[id] = v.name;
        reg.deviceSsh ||= {};
        if (v.ssh) reg.deviceSsh[id] = v.ssh; else delete reg.deviceSsh[id];
        save(`device ${id} edited`);
      },
    });
  } else if (d.toggleConn) {
    const c = reg.connections.find((x) => x.id === d.toggleConn);
    c.status = c.status === 'connected' ? 'off' : 'connected';
    save(`${c.name}: ${c.status}`);
  } else if (d.addConn !== undefined) editConnection(null);
  else if (d.editConn) editConnection(reg.connections.find((x) => x.id === d.editConn));
  else if (d.cred) editCredential(reg.connections.find((x) => x.id === d.cred));
  else if (d.handover) connectionDevices(reg.connections.find((x) => x.id === d.handover));
  else if (d.addPlace !== undefined) editPlace();
  else if (d.editPlace) editPlace(Number(d.editPlace));
  else if (d.noteRepo) {
    openDialog({
      title: d.noteRepo, fields: [{ name: 'note', label: 'Ground truth for', value: reg.repoNotes?.[d.noteRepo] || '' }],
      onSave(v) { reg.repoNotes ||= {}; if (v.note) reg.repoNotes[d.noteRepo] = v.note; else delete reg.repoNotes[d.noteRepo]; save('Saved'); },
    });
  } else if (b.id === 'refresh') {
    b.disabled = true;
    load(true).then(() => toast('Checked again')).finally(() => { b.disabled = false; });
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'repo-filter') { ui.repoFilter = e.target.value; render(); }
});

load().catch((e) => { $('#view').innerHTML = `<p class="sub danger-text">Atlas's server did not answer (${esc(e.message)}).</p>`; });
setInterval(() => { if (!dlg.open) load().catch(() => {}); }, 30_000);
