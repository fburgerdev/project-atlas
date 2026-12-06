// Atlas mock: four views over static sample data (data.js), a hash router and a mock install dialog.
// Nothing is deployed or connected for real; changes live in memory until reload.

const D = window.ATLAS_DATA;
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const byId = (list, id) => list.find((x) => x.id === id);
const providersOf = (cap) => D.connections.filter((c) => c.provides === cap);
const isMet = (cap) => providersOf(cap).some((c) => c.status === 'connected');
const unmetRequired = (app) => app.requires.filter((cap) => !isMet(cap));
const appsUsing = (cap) => D.apps.filter((a) => a.requires.includes(cap) || a.optional.includes(cap));

function capChip(cap, required) {
  const met = isMet(cap);
  const providers = providersOf(cap).filter((c) => c.status === 'connected').map((c) => c.name).join(' or ');
  const cls = met ? (required ? 'ok' : 'optional') : (required ? 'danger' : 'off');
  const title = met ? `${D.capabilities[cap]}: met by ${providers}` : `${D.capabilities[cap]}: no working connection`;
  return `<span class="chip ${cls}" title="${esc(title)}">${esc(cap)}${required ? '' : '?'}</span>`;
}

function toast(text) {
  const t = $('#toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ---------- Views ---------- */

const views = {
  apps() {
    const tiles = D.apps.map((app) => {
      const unmet = unmetRequired(app);
      const devices = app.devices.length
        ? app.devices.map((id) => `<span class="chip">${esc(byId(D.devices, id).name)}</span>`).join('')
        : '<span class="chip off">not installed</span>';
      return `
        <article class="card ${unmet.length ? 'alert' : ''}">
          <div class="card-head">
            <div class="app-mark">${esc(app.name[0])}</div>
            <div><div class="card-title">${esc(app.name)}</div><div class="card-about">${esc(app.about)}</div></div>
          </div>
          <div><div class="label">Needs</div><div class="row">
            ${app.requires.map((c) => capChip(c, true)).join('')}
            ${app.optional.map((c) => capChip(c, false)).join('')}
            ${app.requires.length + app.optional.length ? '' : '<span class="chip">nothing</span>'}
          </div></div>
          <div><div class="label">Runs on</div><div class="row">${devices}</div></div>
          ${unmet.length ? `<div class="card-about" style="color:var(--danger)">Won't start: ${unmet.map((c) => esc(D.capabilities[c].toLowerCase())).join(', ')} has no working connection.</div>` : ''}
          <div class="row"><button class="small" data-install-app="${app.id}">Install on device</button></div>
        </article>`;
    }).join('');
    return `
      <header class="view">
        <div><h1>Apps</h1><p class="sub">Each app needs capabilities, not providers. <span class="chip ok">met</span> <span class="chip optional">optional?</span> <span class="chip danger">unmet</span></p></div>
        <button class="primary" data-install-app="">Install on device</button>
      </header>
      <div class="grid">${tiles}</div>`;
  },

  devices() {
    const cards = D.devices.map((dev) => {
      const apps = D.apps.filter((a) => a.devices.includes(dev.id));
      const list = apps.length
        ? apps.map((a) => `<div class="row" style="justify-content:space-between"><span>${esc(a.name)}</span><span class="chip ${unmetRequired(a).length ? 'danger' : 'ok'}">${unmetRequired(a).length ? 'blocked' : 'running'}</span></div>`).join('')
        : '<div class="card-about">No apps yet.</div>';
      return `
        <article class="card">
          <div class="card-head" style="justify-content:space-between">
            <div><div class="card-title">${esc(dev.name)}</div><div class="card-about">${esc(dev.kind)}</div></div>
            <span class="status ${dev.status}">${esc(dev.status)}</span>
          </div>
          <div class="label">${esc(dev.address)}</div>
          <div><div class="label">Installed</div><div style="display:flex;flex-direction:column;gap:6px;margin-top:6px">${list}</div></div>
          <div class="row"><button class="small" data-install-device="${dev.id}" ${dev.status === 'planned' ? 'disabled' : ''}>Install an app here</button></div>
        </article>`;
    }).join('');
    return `
      <header class="view">
        <div><h1>Devices</h1><p class="sub">Every machine that runs something, reached over Tailscale.</p></div>
        <button class="primary" data-mock="Registering a device comes after the mock.">Register device</button>
      </header>
      <div class="grid">${cards}</div>`;
  },

  connections() {
    const broken = D.connections.find((c) => c.status !== 'connected');
    const rows = D.connections.map((c) => {
      const users = appsUsing(c.provides);
      const isKey = broken && c.id === broken.id;
      return `
        <tr class="${isKey ? 'focus' : ''}">
          <td><strong>${esc(c.name)}</strong><div class="card-about">${esc(c.detail)}</div></td>
          <td><span class="chip">${esc(c.provides)}</span><div class="card-about">${esc(D.capabilities[c.provides])}</div></td>
          <td><span class="status ${c.status}">${esc(c.status)}</span></td>
          <td><div class="row">${users.length ? users.map((a) => `<span class="chip ${a.requires.includes(c.provides) ? '' : 'optional'}">${esc(a.name)}</span>`).join('') : '<span class="card-about">none</span>'}</div></td>
          <td style="text-align:right">${isKey
            ? `<button class="primary small" data-reconnect="${c.id}">Sign in again</button>`
            : `<button class="ghost small" data-mock="Disconnecting is not part of the mock.">Disconnect</button>`}</td>
        </tr>`;
    }).join('');
    return `
      <header class="view">
        <div><h1>Connections</h1><p class="sub">Accounts and services. Each provides one capability; apps pick whichever provider works.</p></div>
        <button data-mock="Adding a connection comes after the mock.">Add connection</button>
      </header>
      <table>
        <thead><tr><th>Connection</th><th>Provides</th><th>Status</th><th>Used by</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  },

  registry() {
    const kinds = ['all', ...new Set(D.registry.map((r) => r.kind))];
    const f = state.registryKind;
    const rows = D.registry.filter((r) => f === 'all' || r.kind === f).map((r) => `
      <tr><td class="mono">${esc(r.name)}</td><td><span class="chip">${esc(r.kind)}</span></td><td>${esc(r.where)}</td><td>${esc(r.truth)}</td></tr>`).join('');
    return `
      <header class="view">
        <div><h1>Registry</h1><p class="sub">Every ground-truth place, and what it is the truth for.</p></div>
        <button data-mock="Adding a place comes after the mock.">Add place</button>
      </header>
      <div class="filters">${kinds.map((k) => `<button class="small ${k === f ? 'on' : ''}" data-kind="${k}">${k}</button>`).join('')}</div>
      <table>
        <thead><tr><th>Place</th><th>Kind</th><th>Where</th><th>Ground truth for</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  },
};

/* ---------- Router ---------- */

const state = { registryKind: 'all' };

function render() {
  const name = (location.hash.slice(1) || 'apps');
  const view = views[name] ? name : 'apps';
  $('#view').innerHTML = views[view]();
  document.querySelectorAll('.rail nav a').forEach((a) => a.classList.toggle('on', a.dataset.view === view));
}
window.addEventListener('hashchange', render);

/* ---------- Install dialog (mock) ---------- */

const dlg = $('#install');
const form = $('form', dlg);

function fillSelect(sel, items, chosen) {
  sel.innerHTML = items.map((x) => `<option value="${x.id}" ${x.id === chosen ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
}

function updateCheck() {
  const app = byId(D.apps, form.app.value);
  const dev = byId(D.devices, form.device.value);
  const lines = [];
  let ok = true;
  if (dev.status === 'planned') { lines.push(`<div style="color:var(--danger)">${esc(dev.name)} is not set up yet.</div>`); ok = false; }
  if (app.devices.includes(dev.id)) { lines.push(`<div class="card-about">${esc(app.name)} already runs on ${esc(dev.name)}.</div>`); ok = false; }
  for (const cap of app.requires) {
    const met = isMet(cap);
    if (!met) ok = false;
    const by = providersOf(cap).filter((c) => c.status === 'connected').map((c) => c.name).join(' or ');
    lines.push(`<div class="line"><span>${esc(D.capabilities[cap])}</span><span class="chip ${met ? 'ok' : 'danger'}">${met ? esc(by) : 'missing'}</span></div>`);
  }
  for (const cap of app.optional) {
    const met = isMet(cap);
    lines.push(`<div class="line"><span>${esc(D.capabilities[cap])} <span class="card-about">optional</span></span><span class="chip ${met ? 'optional' : 'off'}">${met ? 'available' : 'without'}</span></div>`);
  }
  if (!app.requires.length && !app.optional.length) lines.push('<div class="card-about">Needs no connections.</div>');
  if (ok && dev.status === 'offline') lines.push(`<div class="card-about">${esc(dev.name)} is offline; it installs when it comes back.</div>`);
  $('#install-check').innerHTML = lines.join('');
  $('#install-ok').disabled = !ok;
}

function openInstall(appId, deviceId) {
  const freeApp = deviceId && D.apps.find((a) => !a.devices.includes(deviceId) && !unmetRequired(a).length);
  fillSelect(form.app, D.apps, appId || (freeApp || D.apps[0]).id);
  const app = byId(D.apps, form.app.value);
  const firstFree = D.devices.find((d) => d.status !== 'planned' && !app.devices.includes(d.id));
  fillSelect(form.device, D.devices, deviceId || (firstFree || D.devices[0]).id);
  updateCheck();
  dlg.showModal();
}

form.addEventListener('change', updateCheck);
dlg.addEventListener('close', () => {
  if (dlg.returnValue !== 'ok') return;
  const app = byId(D.apps, form.app.value);
  const dev = byId(D.devices, form.device.value);
  app.devices.push(dev.id);
  render();
  toast(`${app.name} installed on ${dev.name} (mock)`);
});

/* ---------- Clicks ---------- */

document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.closest('dialog')) return;
  if (b.dataset.installApp !== undefined) openInstall(b.dataset.installApp || null, null);
  else if (b.dataset.installDevice) openInstall(null, b.dataset.installDevice);
  else if (b.dataset.kind) { state.registryKind = b.dataset.kind; render(); }
  else if (b.dataset.reconnect) {
    byId(D.connections, b.dataset.reconnect).status = 'connected';
    render();
    toast('Signed in again (mock)');
  } else if (b.dataset.mock) toast(b.dataset.mock);
});

render();
