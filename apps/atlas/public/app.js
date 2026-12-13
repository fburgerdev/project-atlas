// Atlas UI: views over the registry (what Florian records) and live state (what the machine reports).
import { CAPABILITIES, connectionUp, providers, isMet, unmetRequired, installState, uniqueId, sortedApps, isSelfApp, kindOf, slug } from './model.js';
import { buildGraph, neighbours, contractsOf, summary, cleanPath, BRAIN_REPO, BRAIN_DIR } from './contracts.js';
import { reposView, loadLeases, loadLocations, leaseTable } from './repos-view.js';
import { gmailRoute, gmailSettings } from './gmail-settings.js';
import { backupStatus } from './backup-status.js';
import { launcherAction, liveInstall, runningSlide, runningStep } from './model.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ai = $('#workspace-ai');
let confirmed;
async function workspaceAI(provider) {
  ai.disabled = true;
  const state = $('#ai-state');
  try {
    const response = await fetch('/api/workspace-model', provider === undefined ? {cache:'no-store'} :
      { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({provider}) });
    if (!response.ok) throw Error();
    confirmed = ai.value = (await response.json()).provider;
    state.textContent = confirmed ? 'Applies to new turns and automatic work.' : 'Each app chooses its AI.';
  } catch {
    ai.value = confirmed || '';
    state.textContent = 'Could not verify. Check the Director and refresh.';
  } finally { ai.disabled = false; }
}
ai.onchange = () => workspaceAI(ai.value);
workspaceAI();
window.addEventListener('focus', () => { if (!ai.disabled) workspaceAI(); });

let reg = null;   // registry
let live = { devices: [], repos: [], checks: {}, probes: {} };
let con = null;   // contracts: { written, contracts, results, checkedAt }
const ui = { repoFilter: '', sel: null, histApp: '' };
let data = null;  // the data home and the apps run here: { home, apps, deploy, repo }
let hist = null;  // { app, rows } once asked for
const gmail = gmailSettings(() => { if (gmailRoute(location.hash)) render(); });
let focusGmailGrant = true;
let lastGmailHtml = '';

async function loadData() {
  const res = await fetch('/api/data');
  if (!res.ok) throw new Error('data ' + res.status);
  data = await res.json();
  render();
}

async function loadContracts(refresh = false) {
  const res = await fetch('/api/contracts' + (refresh ? '?refresh=1' : ''));
  if (!res.ok) throw new Error('contracts ' + res.status);
  con = await res.json();
  render();
}

/* ---------- Data ---------- */

async function load(refresh = false) {
  let director;
  try {
    const response = await fetch('/api/director');
    if (response.ok) director = await response.json();
  } catch {}
  live.director = director;
  const res = await fetch('/api/state' + (refresh ? '?refresh=1' : ''));
  if (!res.ok && currentView() === 'repos') return render();
  if (!res.ok && director && !gmailRoute(location.hash)) {
    reg = null;
    viewBody.innerHTML = directorPanel() + '<p role="status">Shared state unavailable. Check the director connection.</p>' +
      (director.peers || []).map(id => `<button data-setup-peer="${esc(id)}">Set up Atlas on ${esc(id)}</button>`).join('');
    return;
  }
  if (!res.ok) throw new Error('state ' + res.status);
  ({ registry: reg, live } = await res.json());
  if (live.instance) {
    document.title = 'Atlas · ' + live.instance;
    $('.brand span').textContent = document.title;
  }
  live.director = director;
  const hm = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const s = live.sync || {};
  const h = live.home;
  const sync = s.mode === 'home'
    ? `<span class="${h?.error ? 'danger-text' : ''}">${esc(backupStatus(h))}</span>`
    : s.mode === 'git'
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
const deviceName = (id) => reg?.deviceNames?.[id] || live.devices.find((d) => d.id === id)?.hostname || id;
const knownDevices = () => {
  const devices = [...live.devices];
  if (live.selfDevice && !devices.some(d => d.id === live.selfDevice))
    devices.unshift({ id: live.selfDevice, hostname: live.selfDevice, self: true, online: true });
  const ids = new Set(devices.map((d) => d.id));
  const extra = reg.apps.flatMap((a) => (a.installs || []).map((i) => i.device)).filter((id) => !ids.has(id));
  return [...devices, ...[...new Set(extra)].map((id) => ({ id, hostname: id, os: '', online: false, missing: true }))];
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

async function showLyraChoices(button,choices,target) {
  const {lyraAdoptionChoices} = await import('./lyra-adoption.js');
  const container = button.parentElement;
  container.dataset.lyraChoices = '';
  lyraAdoptionChoices(container,choices,(selected,clicked) => adoptExistingLyra(clicked,target,selected));
}
async function adoptExistingLyra(button, target, choice) {
  button.disabled = true;
  try {
    const result = await post('/api/handovers/adopt-existing-lyra', {target,choice});
    if (result.choices) await showLyraChoices(button,result.choices,target);
    else await load(true);
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
}
// Library reconciliation is a one-time migration in Details. The launcher
// works exclusively from the runner's shared per-app handover state.
function librarySetup(app) {
  const h = live.handovers;
  if (app.path !== 'apps/lyra' || !h?.lyra || h.records.lyra) return '';
  const state = h.lyra;
  const actions = [];
  if (!state.prepared) {
    actions.push('<button data-lyra-prepare>Prepare this device</button>');
    if (!state.owner) for (const id of h.adoptionPeers || [])
      actions.push(`<button data-lyra-adopt="${esc(id)}">Adopt existing library with ${esc(deviceName(id))}</button>`);
  }
  if (state.pending) actions.push('<button data-lyra-publish>Retry publication</button>');
  return actions.length ? `<div class="row">${actions.join('')}</div>` : '';
}

function handoverCard(app) {
  const name = app.path?.split('/')[1] || app.id;
  const h = live.handovers;
  const state = h?.apps?.[name];
  const local = live.selfDevice || h?.device;
  const owner = h?.owners?.[name];
  const installed = state?.prepared || app.installs?.some(i => i.device === local);
  const status = installed ? `<div class="card-about">Installed on ${esc(deviceName(local))}${owner && owner !== local ? ' · Standby' : ''}</div>` : '';
  const notice = state?.notice ? `<div role="status">${esc(state.notice)}</div>` : '';
  return status + notice + (state ? handoverStatus(name, state, h, owner) : '');
}

function handoverStatus(name, state, h, owner) {
  if (state.progress) return `<div class="row foot" role="status">${esc(state.progress)}</div>`;
  const r = h.records[name];
  const button = (label, retry = '') => `<button data-transfer-app="${esc(name)}" data-retry="${esc(retry)}">${label}</button>`;
  if (r && !['here','away'].includes(r.phase)) {
    const labels = { checking: 'Checking devices', stopping: 'Stopping', publishing: 'Uploading', sending: 'Contacting destination', prepared: 'Waiting for data', applying: 'Downloading', starting: 'Starting', here: 'Healthy' };
    const phase = r.remotePhase || r.phase;
    const text = deviceName(r.from) + ' → ' + deviceName(r.to) + ' · ' + (labels[phase] || phase);
    return `<div class="row foot" role="status">${esc(text)} ${esc(r.error || '')}
      ${r.to === h.device && r.previous
        ? `<button data-return-app="${esc(name)}" data-transfer="${esc(r.id)}">Retry return</button>`
        : r.from === h.device ? button('Retry to ' + esc(deviceName(r.to)), r.id) : ''}</div>`;
  }
  if (r?.phase === 'away')
    return `<div class="row foot"><button data-return-app="${esc(name)}" data-transfer="${esc(r.id)}">Bring here</button></div>`;
  if (!r && owner && owner !== h.device && state.peers.includes(owner) && (state.canAcquire || state.prepared))
    return `<div class="row foot"><button data-acquire-app="${esc(name)}" data-owner="${esc(owner)}">Bring here</button></div>`;
  const error = state.error || h.blockers[name];
  if (error) return `<div class="row foot" role="status">${esc(error)}</div>`;
  if (!h.eligible.includes(name) || !state.peers.length || (owner && owner !== h.device)) return '';
  return `<div class="row foot">${button('Hand over')}${state.pending ? ' · Publication pending' : ''}</div>`;
}

function handover(name, retry, bringBack, acquire) {
  const h = live.handovers;
  const submit = device => {
    const pending = post('/api/handovers/move', { app: name, target: device, retry, bringBack, acquire });
    const poll = setInterval(async () => {
      try {
        const response = await fetch('/api/handovers');
        if (response.ok) { live.handovers = await response.json(); render(); }
      } catch {}
    }, 1500);
    pending.catch(error => toast(error.message, true)).finally(() => {
      clearInterval(poll);
      load().catch(() => {});
    });
  };
  if (acquire) return submit();
  if (retry || bringBack) return submit(h.records[name].to);
  const { peers, note } = h.apps[name];
  const label = reg.apps.find(app => app.path === 'apps/' + name)?.name || name;
  openDialog({ title: 'Hand over ' + label, okText: 'Hand over',
    fields: [{ name: 'device', label: 'Destination', type: 'select', options: peers.map(id => [id, deviceName(id)]) },
      ...(note ? [{name:'transfer-note',type:'html'}] : [])],
    onSave: values => submit(values.device) });
  if (note) $('#transfer-note').textContent = note;
}

function installRow(app, install, label, extra = '') {
  const i = liveInstall(app,install,live);
  const name = app.path?.split('/')[1] || app.id;
  const state = live.handovers?.apps?.[name];
  const owner = live.handovers?.owners?.[name];
  if (state && owner) {
    const action = launcherAction(app, live, data?.apps);
    return `<div class="row"><span>${esc(label)} · ${owner === i.device ? 'Owner' : 'Standby'}</span>${owner === i.device && action.url
      ? `<a href="${esc(action.url)}" target="_blank" rel="noopener">Open</a>` : ''}</div>`;
  }
  const st = installState(app, i, reg, checks(), live.probes);
  // A desktop app with new code: rebuilt by Atlas (at once, or once it is closed).
  const d = i.desktop && live.desktop?.[String(app.path || '').split('/')[1]];
  const NOTE = { waiting: 'update once closed', building: 'updating…', failed: 'update failed, tries again' };
  const note = d && NOTE[d.state] ? `<span class="ui-chip ${d.state === 'failed' ? TONE.danger : TONE.off}" title="${esc(d.error || '')}">${NOTE[d.state]}</span>` : '';
  return `<div class="install">
    <span>${esc(label)}</span>
    <span class="row">
      <span class="ui-chip ${TONE[STATE_CHIP[st]]}">${st}</span>${note}
      ${i.url && st === 'up' ? `<a class="open" href="${esc(i.url)}" target="_blank" rel="noopener">Open</a>` : ''}${extra}
    </span></div>`;
}

/* ---------- Views ---------- */

function directorPanel() {
  const state = live.director;
  if (live.handovers?.lyra?.equalPeers && !state?.owner) return '';
  if (!state?.owner) return `<p role="status">Managing Director unavailable. ${esc(state?.reason || '')}</p>`;
  const destinations = [state.device, ...(state.peers || [])].filter(id => id !== state.owner);
  const controls = state.pending
    ? `<span>${esc(state.phase)} · ${esc(deviceName(state.pending.from))} → ${esc(deviceName(state.pending.to))}</span>
       <button data-director-retry>Retry handover</button>`
    : destinations.map(id => `<button data-director-target="${esc(id)}">Move to ${esc(deviceName(id))}</button>`).join('');
  return `<section class="ui-card card"><h2>Managing Director</h2><div class="row" role="status">
    ${esc(deviceName(state.owner))} ${controls}</div></section>`;
}

const views = {
  apps() {
    const tiles = sortedApps(reg.apps).map(app => {
      const action = launcherAction(app, live, data?.apps);
      const owner = live.handovers?.owners?.[app.path?.split('/')[1] || app.id];
      const details = '#app/' + encodeURIComponent(app.id);
      let primary;
      if (action.url) primary = `<a class="launch-action" href="${esc(action.url)}" target="_blank" rel="noopener">Open</a>`;
      else if (action.desktop) primary = `<button data-open-desktop="${esc(app.id)}">Open</button>`;
      else if (action.runner) primary = `<button data-start-app="${esc(action.runner)}">Start</button>`;
      else if (action.label === 'Install') primary = `<button data-install-app="${esc(app.id)}" data-device="${esc(action.device)}">Install</button>`;
      else primary = `<a href="${esc(details)}">Details</a>`;
      return `<article class="ui-card card launcher-card"><div class="card-head">
        <div class="app-mark"><img src="/api/icon/${esc(app.id)}" alt="" onerror="this.onerror=null;this.src='app-icon.svg'"></div>
        <div class="grow"><h2>${esc(app.name)}</h2><div class="card-about">${esc(app.about)}</div></div></div>
        <div class="row foot">${primary}${owner ? `<span class="card-about">Owner · ${esc(deviceName(owner))}</span>` : action.device ? `<span class="card-about">${esc(deviceName(action.device))}</span>` : ''}
        ${action.label !== 'Details' ? `<a class="repo" href="${esc(details)}">Details</a>` : ''}</div>${handoverCard(app)}</article>`;
    }).join('');
    return `<header class="view"><h1>Apps</h1><button class="ui-quiet" data-add-app>Add app</button></header>
      ${directorPanel()}<div class="grid">${tiles || '<p>No apps yet.</p>'}</div>`;
  },

  app() {
    const app = reg.apps.find(a => '#app/' + encodeURIComponent(a.id) === location.hash);
    if (!app) return '<a href="#apps">Apps</a><p>App not found.</p>';
    const runner = data?.apps?.find(r => app.path === 'apps/' + r.name);
    const unmet = unmetRequired(app, reg, checks());
    const me = isSelfApp(app);
    const here = live.selfDevice || live.devices.find((d) => d.self)?.id;
    const installs = (app.installs || []).map((i) => installRow(app, i, deviceName(i.device),
      me && i.device === here
        ? '<span class="ui-label" title="Atlas can’t remove itself from the device it runs on">running here</span>'
        : `<button class="ui-quiet ui-small icon" title="Take off this device" data-uninstall="${esc(app.id)}" data-device="${esc(i.device)}">×</button>`)).join('')
      || '<div class="card-about">Not on any device yet.</div>';
    const tile = `
      <article class="ui-card card ${unmet.length ? 'alert' : ''} ${me ? 'self' : ''}">
        <div class="card-head">
          <div class="app-mark"><img src="/api/icon/${esc(app.id)}" alt="" onerror="this.onerror=null;this.src='app-icon.svg'"></div>
          <div class="grow"><div class="card-title">${esc(app.name)}</div><div class="card-about">${esc(app.about)}</div></div>
          <button class="ui-quiet ui-small" data-edit-app="${esc(app.id)}">Edit</button>
        </div>
        <div><div class="ui-label">Needs</div><div class="row">
          ${(app.requires || []).map((c) => capChip(c, true)).join('')}
          ${(app.optional || []).map((c) => capChip(c, false)).join('')}
          ${(app.requires || []).length + (app.optional || []).length ? '' : '<span class="ui-chip">nothing</span>'}
        </div></div>
        <div><div class="ui-label">Installations</div><div class="installs">${installs}</div></div>
        ${runner ? `<div class="card-about">Local runner · ${esc(runner.state)}${runner.error ? ' · ' + esc(runner.error) : ''}</div>` : ''}
        ${(app.installs || []).map(install => {
          const i = liveInstall(app,install,live);
          const result = live.probes?.[app.id + '@' + i.device];
          const check = i.desktop ? (result === 'up' ? 'Program installed' : result === 'down' ? 'Program missing' : 'Program not checked')
            : i.url ? (result === 'up' ? 'Answered' : result === 'down' ? 'Did not answer' : 'No result yet') + ' · ' + i.url : 'No address recorded';
          return `<div class="card-about">${esc(deviceName(i.device))} · ${esc(check)}</div>`;
        }).join('')}
        ${unmet.length ? `<div class="card-about danger-text">Missing connection for ${unmet.map((c) => esc((CAPABILITIES[c] || c).toLowerCase())).join(', ')}.</div>` : ''}
        <div class="row foot">
          <button class="ui-small" data-install-app="${esc(app.id)}">Install on device</button>
          ${librarySetup(app)}
          ${app.path === 'apps/hestia' || ['dot', 'hestia'].includes(app.id) ? '<a href="#apps/hestia/access">Hestia access</a>' : ''}
          ${app.repo && live.instance && !/^[\w-]+\/[\w.-]+$/.test(app.repo) ? `<span class="repo">${esc(app.repo)}</span>` : app.repo ? `<a class="repo" href="https://github.com/${esc(app.repo)}${app.path ? `/tree/main/${esc(app.path)}` : ''}" target="_blank" rel="noopener">${esc(app.repo)}${app.path ? `/${esc(app.path)}` : ''}</a>` : ''}
        </div>
      </article>`;
    return `
      <header class="view">
        <div><a href="#apps">← Apps</a><h1>App details</h1></div>
      </header>
      ${tile}`;
  },

  devices() {
    const cards = knownDevices().map((dev) => {
      const apps = reg.apps.filter((a) => (a.installs || []).some((i) => i.device === dev.id));
      const list = apps.map((a) => installRow(a, a.installs.find((x) => x.device === dev.id), a.name)).join('')
        || '<div class="card-about">No apps yet.</div>';
      const status = dev.missing ? 'not in Tailscale' : dev.online ? 'online' : 'offline';
      const setup = live.handovers?.setup?.[dev.id];
      return `
        <article class="ui-card card">
          <div class="card-head">
            <div class="grow"><div class="card-title">${esc(deviceName(dev.id))}${dev.self ? ' <span class="ui-label">this one</span>' : ''}</div>
              <div class="card-about">${esc(dev.os || '')}${dev.lastSeen && !dev.online ? ' · seen ' + esc(ago(dev.lastSeen)) : ''}</div></div>
            <span class="status ${dev.online ? 'online' : 'offline'}">${status}</span>
          </div>
          <div class="ui-label">${esc(dev.dns || dev.id)}${dev.ip ? ' · ' + esc(dev.ip) : ''}${reg.deviceSsh?.[dev.id] ? ' · ssh ' + esc(reg.deviceSsh[dev.id]) : ''}</div>
          <div><div class="ui-label">Installed</div><div class="installs">${list}</div></div>
          ${dev.hub ? `<a href="${esc(dev.hub)}" target="_blank" rel="noopener">Open Atlas Hub</a>` : ''}
          ${setup ? `<div class="card-about" role="status">${esc(setup.error || setup.hub || 'Peer identity verified')}</div>` : ''}
          <div class="row foot">
            ${!dev.self && dev.online && (dev.hub || reg.deviceSsh?.[dev.id] || live.director?.peers?.includes(dev.id) || ['linux','windows','macos'].includes(dev.os?.toLowerCase()))
              ? `<button class="ui-small" data-setup-peer="${esc(dev.id)}">Set up Atlas peer</button>` : ''}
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
        <div class="row"><a href="#connections/gmail">Personal Gmail</a><button class="ui-primary" data-add-conn>Add connection</button></div>
      </header>
      <table>
        <thead><tr><th>Connection</th><th>Provides</th><th>Status</th><th>Used by</th><th>Credential</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  },

  contracts() {
    const head = (extra = '') => `
      <header class="view">
        <div><h1>Contracts</h1><p class="sub">Atlas's ground truth. Every app has to match them; when one breaks, the app gets repaired, never the contract.</p>${extra}</div>
        <div class="row"><button class="ui-quiet" data-check-contracts>Check now</button><button class="ui-primary" data-add-contract>Add contract</button></div>
      </header>`;
    if (!con) return head() + '<p class="sub">Checking the contracts…</p>';
    const s = summary(con.results);
    const counts = `<p class="sub row">
      <span class="ui-chip ui-sea">${s.holds} hold</span>
      ${s.broken ? `<span class="ui-chip ui-danger">${s.broken} broken</span>` : ''}
      ${s.unknown ? `<span class="ui-chip ui-off">${s.unknown} not checked</span>` : ''}
      ${s.idle ? `<span class="ui-chip ui-off">${s.idle} optional, idle</span>` : ''}
      <span class="ui-label">checked ${esc(con.checkedAt ? new Date(con.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '–')}</span></p>`;
    const graph = buildGraph(reg, con.contracts, con.results, live);
    const byId = Object.fromEntries(con.contracts.map((c) => [c.id, c]));
    const order = { broken: 0, unknown: 1, holds: 2, idle: 3 };
    const KIND = { manifest: 'manifest', connection: 'connection', device: 'device', path: 'repo path' };
    const rows = [...con.contracts].sort((a, b) => order[con.results[a.id]?.state] - order[con.results[b.id]?.state]).map((c) => {
      const r = con.results[c.id] || {};
      const on = ui.sel?.contract === c.id;
      return `<tr class="${on ? 'focus' : ''}" data-sel-contract="${esc(c.id)}">
        <td>${stateChip(r.state)}</td>
        <td>${esc(c.intent)}</td>
        <td><span class="ui-chip">${KIND[c.kind]}</span></td>
        <td class="card-about">${esc(r.detail || '')}</td>
        <td class="right">${c.written ? `<button class="ui-quiet ui-small" data-edit-contract="${esc(c.id)}">Edit</button>` : '<span class="ui-label" title="Follows from the registry">implied</span>'}</td></tr>`;
    }).join('');
    return head(counts) + `
      <div class="graph-wrap">
        <div class="graph" id="graph">${graphSvg(graph)}</div>
        <aside class="graph-panel">${graphPanel(graph, byId)}</aside>
      </div>
      <div class="section-head"><h2>All contracts <span class="ui-label">${con.contracts.length}</span></h2></div>
      <table><thead><tr><th>State</th><th>Contract</th><th>Kind</th><th>Last check</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
  },

  data() {
    const head = `
      <header class="view">
        <div><h1>Data</h1><p class="sub">Every app's data in one repo, a folder per app. Atlas is the only thing that commits: a checkpoint every 15 minutes that replaces the last one, and one commit a day.</p></div>
        ${data?.home?.ready ? '<button class="ui-primary" data-save-data>Save now</button>' : ''}
      </header>`;
    if (!data) return head + '<p class="sub">Loading…</p>';
    const hm = (iso) => (iso ? `${new Date(iso).toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · ${ago(iso)}` : '—');
    const h = data.home;
    const homeCard = !h
      ? '<p class="sub">No data home on this machine. The server keeps it.</p>'
      : `<article class="ui-card card">
          <div class="card-head"><div class="grow"><div class="card-title">${esc(h.repo)}</div><div class="card-about">${esc(h.dir)}</div></div>
            <span class="status ${h.ready && !h.error ? 'connected' : 'broken'}">${h.ready ? (h.error ? 'needs a look' : 'syncing') : 'not set up'}</span></div>
          ${h.error ? `<div class="card-about danger-text">${esc(h.error)}</div>` : ''}
          <table class="kv"><tbody>
            <tr><td>Last checkpoint</td><td>${hm(h.lastCheckpoint)}</td></tr>
            <tr><td>Last push to GitHub</td><td>${hm(h.lastPush)}</td></tr>
            <tr><td>Last commit on main</td><td>${hm(h.lastDayCommit)}${h.pending ? ' <span class="ui-label">newer data waits for tonight</span>' : ''}</td></tr>
            <tr><td>Folders</td><td>${(h.apps || []).map((a) => `<span class="ui-chip">${esc(a)}</span>`).join(' ') || '—'}</td></tr>
            ${h.guard?.blocked?.length ? `<tr><td>Kept out of git</td><td><span class="danger-text">${h.guard.blocked.length} file${h.guard.blocked.length === 1 ? '' : 's'}</span>: ${h.guard.blocked.slice(-6).map((b) => `<div class="card-about"><span class="mono">${esc(b.path)}</span> · ${esc(b.reason)}</div>`).join('')}${h.guard.blocked.length > 6 ? `<div class="card-about">and ${h.guard.blocked.length - 6} more (see datahome.json)</div>` : ''}<div class="card-about">They stay on disk and are not saved. To save one anyway, add its path to "guardAllow" in Atlas's config.json.</div></td></tr>` : ''}
            ${Object.values(h.mirrors || {}).map((m) => `<tr><td>Copied in: ${esc(m.app)}</td><td>from ${esc(m.from)} · ${m.lastPass ? `${m.files} files, ${(m.bytes / 1e6).toFixed(0)} MB, ${esc(ago(m.lastPass))}` : 'not yet'}${m.skipped?.length ? ` · <span class="ui-label" title="${esc(m.skipped.join('\n'))}">${m.skipped.length} over GitHub's size limit, not saved</span>` : ''}${m.error ? ` · <span class="danger-text">${esc(m.error)}</span>` : ''}</td></tr>`).join('')}
          </tbody></table>
        </article>`;
    const STATE = { up: 'ok', starting: 'optional', 'not answering': 'danger', crashed: 'danger', broken: 'danger', stopped: 'off' };
    const appRows = (data.apps || []).map((a) => `<tr>
        <td><strong>${esc(appById(a.name)?.name || a.name)}</strong><div class="card-about">apps/${esc(a.name)}</div></td>
        <td><span class="ui-chip ${TONE[STATE[a.state] || 'off']}">${esc(a.state)}</span>${a.error ? `<div class="card-about">${esc(a.error)}</div>` : ''}</td>
        <td>${a.port ? `<a href="http://127.0.0.1:${a.port}/" target="_blank" rel="noopener">127.0.0.1:${a.port}</a>` : ''}</td>
        <td>${a.since ? esc(ago(a.since)) : ''}</td>
        <td class="right"><button class="ui-quiet ui-small" data-restart-app="${esc(a.name)}">Restart</button></td></tr>`).join('');
    const d = data.deploy;
    const runPart = data.apps?.length ? `
      <div class="section-head"><h2>Run here <span class="ui-label">from ${esc(data.repo || '')}</span></h2><button class="ui-quiet ui-small" data-deploy-now>Check for a new version</button></div>
      <table><thead><tr><th>App</th><th>State</th><th>Address</th><th>Since</th><th></th></tr></thead><tbody>${appRows}</tbody></table>
      <p class="card-about">Version ${esc(d?.head || '?')}${d?.at ? ', checked ' + esc(ago(d.at)) : ''}${d?.last ? `; last deploy ${esc(d.last.from)} → ${esc(d.last.to)}${d.last.restarted.length ? ', restarted ' + esc(d.last.restarted.join(', ')) : ''}` : ''}${d?.error ? ` · <span class="danger-text">${esc(d.error)}</span>` : ''}</p>` : '';
    const folders = h?.apps || [];
    // A mirrored app (Hestia) keeps its data elsewhere and is not run by Atlas: its versions are
    // shown, and restoring is done by hand with the steps for the version picked.
    const mirror = hist ? h?.mirrors?.[hist.app] : null;
    const histRows = hist ? hist.rows.map((r) => `<tr>
        <td>${esc(new Date(r.date).toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}</td>
        <td><span class="ui-chip ${r.kind === 'commit' ? 'ui-sea' : ''}">${r.kind === 'quarter' ? 'quarter hour' : r.kind}</span></td>
        <td>${esc(r.subject)}</td>
        <td class="right">${mirror
          ? `<button class="ui-quiet ui-small" data-mirror-steps="${esc(r.sha)}">How to restore this</button>`
          : `<button class="ui-quiet ui-small" data-restore="${esc(r.sha)}">Restore ${esc(hist.app)} to this</button>`}</td></tr>`).join('') : '';
    const steps = mirror && ui.mirrorSha ? `
      <article class="ui-card card"><div class="card-title">Restoring ${esc(hist.app)} to ${esc(ui.mirrorSha.slice(0, 7))} by hand</div>
        <p class="card-about">Atlas copies ${esc(mirror.from)} into apps/${esc(hist.app)} before every checkpoint and does not run ${esc(hist.app)}, so it cannot put the folder back itself. Press Save now first, so what is there now is kept too.</p>
        <ol class="card-about">
          <li>Stop ${esc(hist.app)}: end its run.cmd and its node process in Task Manager, so it does not start itself again.</li>
          <li>In a terminal, take that version out of the data repo and put it back over the folder (files made since stay; machine-local files are not touched):
<pre>git -C "${esc(h.dir)}" archive -o ${esc(hist.app)}-restore.tar ${esc(ui.mirrorSha)} apps/${esc(hist.app)}
tar -xf ${esc(hist.app)}-restore.tar --strip-components=2 -C "${esc(mirror.from)}"</pre></li>
          <li>Start ${esc(hist.app)} again (on Windows: "Brain app" in the Startup folder). The next checkpoint copies the restored folder in.</li>
        </ol></article>` : '';
    const restorePart = h?.ready ? `
      <div class="section-head"><h2>Restore one app</h2>
        <div class="row"><select id="hist-app">${folders.map((a) => `<option value="${esc(a)}" ${a === ui.histApp ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>
        <button class="ui-quiet ui-small" data-show-history>Show versions</button></div></div>
      <p class="card-about">Commits on main go back as far as the repo does; quarter hours are kept on this machine for the last day or two. Restoring saves the current state first, so it can be undone the same way.${mirror ? ` ${esc(hist.app)} is copied in from its own folder and is restored by hand: pick a version for the steps.` : ''}</p>
      ${steps}
      ${hist ? `<table><thead><tr><th>When</th><th>Kind</th><th>What</th><th></th></tr></thead><tbody>${histRows || '<tr><td colspan="4" class="muted">No versions of this folder yet.</td></tr>'}</tbody></table>` : ''}` : '';
    return head + homeCard + runPart + restorePart;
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

/* ---------- Contracts graph ---------- */

const STATE_TEXT = { holds: 'holds', broken: 'broken', unknown: 'not checked', idle: 'idle' };
const STATE_CLS = { holds: 'ok', broken: 'danger', unknown: 'off', idle: 'off' };
const stateChip = (st) => `<span class="ui-chip ${TONE[STATE_CLS[st] || 'off']}">${STATE_TEXT[st] || 'not checked'}</span>`;

const G = { w: 200, h: 46, gap: 14, cols: [20, 380, 740], width: 960, top: 34 };

// Lays the nodes out in three columns: devices | apps | connections, then repo paths grouped by repo.
function layout(graph) {
  const pos = new Map();
  const labels = [];
  const col = (c) => graph.nodes.filter((n) => n.col === c);
  const apps = sortedApps(reg.apps).map((a) => graph.nodes.find((n) => n.id === `app:${a.id}`)).filter(Boolean);
  const used = new Set(graph.edges.flatMap((e) => [e.from, e.to]));
  const devices = col(0).sort((a, b) => (used.has(b.id) - used.has(a.id)) || a.label.localeCompare(b.label));
  const conns = col(2).filter((n) => n.kind !== 'path');
  const paths = col(2).filter((n) => n.kind === 'path').sort((a, b) => a.repo.localeCompare(b.repo) || a.path.localeCompare(b.path));
  const right = [...conns.map((n) => ({ n })), ...paths.flatMap((n, i) => (i === 0 || paths[i - 1].repo !== n.repo ? [{ group: n.sub }, { n }] : [{ n }]))];
  const step = G.h + G.gap;
  const tall = (list) => list.reduce((y, it) => y + (it.group ? 26 : step), 0);
  const height = Math.max(tall(devices.map((n) => ({ n }))), tall(apps.map((n) => ({ n }))), tall(right)) + G.top;
  const place = (list, c) => {
    let y = G.top + (height - G.top - tall(list)) / 2;
    for (const it of list) {
      if (it.group) { labels.push({ x: G.cols[c], y: y + 18, text: it.group }); y += 26; continue; }
      pos.set(it.n.id, { x: G.cols[c], y }); y += step;
    }
  };
  place(devices.map((n) => ({ n })), 0);
  place(apps.map((n) => ({ n })), 1);
  place(right, 2);
  return { pos, labels, height: height + 6 };
}

function graphSvg(graph) {
  const { pos, labels, height } = layout(graph);
  const focus = ui.sel?.node ? neighbours(graph, ui.sel.node) : null;
  const dimN = (id) => (focus && !focus.nodes.has(id) ? ' dim' : '');
  const edgePath = (e) => {
    const a = pos.get(e.from), b = pos.get(e.to);
    if (!a || !b) return '';
    const left = b.x < a.x;
    const x1 = left ? a.x : a.x + G.w, x2 = left ? b.x + G.w : b.x;
    const y1 = a.y + G.h / 2, y2 = b.y + G.h / 2, mx = (x1 + x2) / 2;
    return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
  };
  const edges = graph.edges.map((e) => {
    const d = edgePath(e);
    if (!d) return '';
    const on = ui.sel?.contract === e.contract;
    const dim = (focus && !focus.edges.includes(e)) || (ui.sel?.contract && !on) ? ' dim' : '';
    return `<g class="edge s-${e.state}${e.optional ? ' optional' : ''}${on ? ' on' : ''}${dim}" data-sel-contract="${esc(e.contract)}">
      <path class="hit" d="${d}"/><path class="line" d="${d}"><title>${esc(con.contracts.find((c) => c.id === e.contract)?.intent || '')}</title></path></g>`;
  }).join('');
  const nodes = graph.nodes.map((n) => {
    const p = pos.get(n.id);
    if (!p) return '';
    const m = n.manifest ? `<circle class="mf s-${n.manifest.state}" cx="${p.x + 14}" cy="${p.y + G.h / 2}" r="4"><title>manifest: ${esc(STATE_TEXT[n.manifest.state])}</title></circle>` : '';
    const tx = p.x + (n.manifest ? 26 : 14);
    return `<g class="node k-${n.kind}${n.self ? ' self' : ''}${n.broken ? ' broken' : ''}${n.missing ? ' missing' : ''}${ui.sel?.node === n.id ? ' on' : ''}${dimN(n.id)}" data-sel-node="${esc(n.id)}">
      <rect x="${p.x}" y="${p.y}" width="${G.w}" height="${G.h}" rx="10"/>${m}
      <text x="${tx}" y="${p.y + (n.sub ? 19 : 28)}" class="t">${esc(n.label.length > 24 ? n.label.slice(0, 23) + '…' : n.label)}</text>
      ${n.sub ? `<text x="${tx}" y="${p.y + 35}" class="s">${esc(n.sub)}</text>` : ''}</g>`;
  }).join('');
  const heads = ['Devices', 'Apps', 'Connections and repos'].map((t, i) => `<text class="colhead" x="${G.cols[i]}" y="14">${t.toUpperCase()}</text>`).join('');
  const groups = labels.map((l) => `<text class="grouphead" x="${l.x}" y="${l.y}">${esc(l.text)}</text>`).join('');
  return `<svg viewBox="0 0 ${G.width} ${height}" width="100%" role="img" aria-label="Contracts graph">${heads}${groups}${edges}${nodes}</svg>`;
}

function graphPanel(graph, byId) {
  const one = (c) => {
    const r = con.results[c.id] || {};
    return `<div class="pc"><div class="row">${stateChip(r.state)}<span class="ui-label">${esc(c.kind === 'path' ? `${c.access} · ${c.repo}` : c.kind)}</span></div>
      <div>${esc(c.intent)}</div><div class="card-about">${esc(r.detail || '')}</div>
      ${c.written ? `<div><button class="ui-quiet ui-small" data-edit-contract="${esc(c.id)}">Edit</button></div>` : ''}</div>`;
  };
  if (ui.sel?.contract && byId[ui.sel.contract]) return `<h2>Contract</h2>${one(byId[ui.sel.contract])}<p class="card-about"><a href="#contracts" data-clear-sel>Show everything</a></p>`;
  if (ui.sel?.node) {
    const n = graph.nodes.find((x) => x.id === ui.sel.node);
    const ids = contractsOf(graph, ui.sel.node);
    const broken = ids.filter((id) => con.results[id]?.state === 'broken').length;
    return `<h2>${esc(n?.label || '')}</h2><p class="card-about">${ids.length} contract${ids.length === 1 ? '' : 's'}${broken ? `, <span class="danger-text">${broken} broken</span>` : ''}. A change here touches what is lit.</p>
      ${ids.map((id) => byId[id] && one(byId[id])).join('')}<p class="card-about"><a href="#contracts" data-clear-sel>Show everything</a></p>`;
  }
  const broken = con.contracts.filter((c) => con.results[c.id]?.state === 'broken');
  return `<h2>${broken.length ? 'Broken' : 'All hold'}</h2>
    ${broken.length ? broken.map(one).join('') : '<p class="card-about">Every contract that could be checked holds.</p>'}
    <p class="card-about">Click a node to light what a change to it touches; click a line for its contract. The dot on an app is its manifest.</p>`;
}

// A written contract: an app writes or reads a path in a repo (a brain folder, a file another app reads).
function editContract(id) {
  const written = con.written || [];
  const c = written.find((x) => x.id === id);
  const isNew = !c;
  const cur = c || { app: sortedApps(reg.apps).find((a) => !isSelfApp(a))?.id || '', repo: live.contractRepo || BRAIN_REPO, path: `${BRAIN_DIR}/`, access: 'writes', intent: '' };
  const repoOptions = [...new Set([live.contractRepo || BRAIN_REPO, ...live.repos.map((r) => r.name), cur.repo])].map((r) => [r, r]);
  openDialog({
    title: isNew ? 'Add contract' : 'Edit contract',
    fields: [
      { name: 'app', label: 'App', type: 'select', options: sortedApps(reg.apps).map((a) => [a.id, a.name]), value: cur.app },
      { name: 'access', label: 'It', type: 'select', options: [['writes', 'writes'], ['reads', 'reads']], value: cur.access },
      { name: 'repo', label: 'Repo', type: 'select', options: repoOptions, value: cur.repo },
      { name: 'path', label: 'Path in the repo (a folder or a file)', value: cur.path, required: true, placeholder: 'Inbox/Hermes' },
      { name: 'intent', label: 'Intent, in plain words', value: cur.intent, required: true, placeholder: 'Hermes writes one file per message here; nothing else writes here.' },
    ],
    onSave(v) {
      if (!v.path || !v.intent) return;
      const next = { id: c?.id || uniqueId(`${v.app}-${slug(cleanPath(v.path).split('/').pop())}`, written.map((x) => x.id)), app: v.app, repo: v.repo, path: cleanPath(v.path), access: v.access, intent: v.intent };
      const list = isNew ? [...written, next] : written.map((x) => (x.id === id ? next : x));
      saveContracts(list, isNew ? `contract ${next.id} added` : `contract ${next.id} changed`);
    },
    onDelete: isNew ? null : () => {
      if (!confirm('Delete this contract? Atlas stops checking it.')) return;
      saveContracts(written.filter((x) => x.id !== id), `contract ${id} deleted`);
    },
  });
}

async function saveContracts(list, message) {
  const res = await fetch('/api/contracts', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Atlas-Message': message }, body: JSON.stringify({ contracts: list }) });
  if (!res.ok) { toast('Could not save: ' + ((await res.json().catch(() => ({}))).error || res.status), true); return; }
  toast(message[0].toUpperCase() + message.slice(1));
  ui.sel = null;
  loadContracts().catch(() => {});
}

/* ---------- Render ---------- */

function currentView() {
  if (location.hash.startsWith('#app/')) return 'app';
  const name = location.hash.slice(1);
  return views[name] ? name : 'apps';
}

const panel = $('#running-template').content.firstElementChild.cloneNode(true);
const viewBody = document.createElement('div');
$('#view').replaceChildren(panel, viewBody);
let runningKey = null;
function webUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(value, location.href);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}
function showRunning(visible, delta = 0) {
  panel.hidden = !visible;
  const inventory = visible ? live.runningInstances || [] : [];
  const rows = inventory.filter(instance => instance.status === 'running');
  $('.running-checks', panel).textContent = inventory.filter(instance => instance.status !== 'running')
    .map(instance => instance.name + ' on ' + instance.deviceName + ' · ' + instance.status
      + ' · Checked ' + new Date(instance.checkedAt).toLocaleString()).join('\n');
  const { row, index, available, preview } = runningSlide(rows, runningKey, delta);
  if (visible) runningKey = row?.key;
  const buttons = panel.querySelectorAll('button');
  buttons[0].disabled = index === 0;
  buttons[1].disabled = index >= rows.length - 1;
  $('.running-nav', panel).hidden = rows.length < 2;
  $('.position', panel).textContent = (index + 1) + ' / ' + rows.length;
  const open = available && webUrl(row?.openUrl);
  const details = row ? `<img alt="" src="${esc(webUrl(row.icon) || 'app-icon.svg')}"><div><strong>${esc(row.name)}</strong> · ${esc(row.deviceName || row.device)}<br><small>${esc(row.native ? 'Native app · ' : '')}${esc(row.status)}${row.revision ? ' · Started at ' + esc(row.revision.slice(0,7)) : ''} · ${row.checkedAt ? 'Checked ' + esc(new Date(row.checkedAt).toLocaleString()) : 'No check recorded'}</small></div>${open ? `<a href="${esc(open)}" target="_blank" rel="noopener">Open app ↗</a>` : ''}` : 'No running apps reported.';
  const slide = $('.running-slide', panel);
  if (slide.dataset.markup !== details) { slide.innerHTML = details; slide.dataset.markup = details; }
  const host = $('.running-preview', panel);
  const src = webUrl(preview);
  if (host.firstElementChild?.src !== src) {
    host.replaceChildren();
    if (src) {
      const frame = document.createElement('iframe');
      frame.title = row.name + ' preview on ' + (row.deviceName || row.device);
      frame.src = src;
      host.append(frame);
    }
  }
}
panel.querySelectorAll('button').forEach((button, i) => button.onclick = () => showRunning(true, i ? 1 : -1));
panel.addEventListener('keydown', event => {
  const step = runningStep(event.key);
  if (step) { event.preventDefault(); showRunning(true, step); }
});
let touch;
panel.addEventListener('touchstart', event => { touch = event.touches.length === 1 ? event.touches[0] : null; }, { passive: true });
panel.addEventListener('touchend', event => {
  if (!touch) return;
  const end = event.changedTouches[0];
  const step = runningStep('', end.clientX - touch.clientX, end.clientY - touch.clientY);
  touch = null;
  if (step) showRunning(true, step);
});
function render() {
  const route = gmailRoute(location.hash);
  if (!reg && !route && currentView() !== 'repos') return;
  const view = route ? (route.appView ? 'apps' : 'connections') : currentView();
  const focused = document.activeElement?.id;
  const scroll = $('#view').scrollTop;
  const html = route ? gmail.view(route, reg, live) : views[view]();
  if (route && lastGmailHtml === html) return;
  lastGmailHtml = route ? html : '';
  showRunning(view === 'apps' && !route);
  viewBody.innerHTML = html;
  $('#view').scrollTop = scroll;
  document.querySelectorAll('.rail nav a').forEach((a) => {
    const active = a.dataset.view === (view === 'app' ? 'apps' : view);
    a.classList.toggle('on', active);
    if (active && a.closest('#manage')) $('#manage').open = true;
    if (active) a.setAttribute('aria-current', route ? 'location' : 'page');
    else a.removeAttribute('aria-current');
  });
  if (route && !dlg.open) {
    const target = focusGmailGrant && (document.getElementById('gmail-' + (route.appView ? 'hestia' : route.from)) || $('#gmail-help'));
    if (target) { target.focus(); focusGmailGrant = false; }
    else if (focused?.startsWith('gmail-')) document.getElementById(focused)?.focus({ preventScroll: true });
  }
  if (focused === 'repo-filter' && view === 'repos') { const el = $('#repo-filter'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
}
window.addEventListener('hashchange', () => {
  if (['apps','repos'].includes(currentView()) && !gmailRoute(location.hash)) $('#manage').open = false;
  $('#view').scrollTop = 0;
  focusGmailGrant = true;
  if (gmailRoute(location.hash)) gmail.refresh();
  render();
});
window.addEventListener('pageshow', event => {
  if (event.persisted && gmailRoute(location.hash)) gmail.refresh();
});

/* ---------- Repos: the lease table (repos-view.js) ---------- */
views.repos = () => reposView(deviceName);
const refreshLeases = () => loadLeases().then(() => {
  const table = $('#lease-table');
  if (table) table.innerHTML = leaseTable();
});
function refreshRepos() {
  if (currentView() !== 'repos') return;
  refreshLeases();
  loadLocations(() => { if (currentView() === 'repos') render(); });
}
window.addEventListener('hashchange', refreshRepos);
window.addEventListener('pageshow', event => { if (event.persisted) refreshRepos(); });
setInterval(() => { if (currentView() === 'repos') refreshLeases(); }, 5_000);
/* ---------- end Repos ---------- */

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
        const how = p.installable && p.kind === 'local'
          ? live.instance ? '<div class="card-about">Install prepares this app. Select Start in the launcher when you want it to run.</div>'
          : '<div class="card-about">Atlas runs it on this machine from project-atlas: starts it, restarts it if it stops, deploys every new version, and keeps its data in data-project-atlas.</div>'
          : p.installable && p.kind === 'desktop'
          ? '<div class="card-about">Atlas installs this desktop app on this machine from project-atlas (it builds it first, which takes a few minutes).</div>'
          : p.installable
          ? `<div class="card-about">Atlas installs it over SSH (<span class="mono">${esc(p.target)}</span>): clone, set up, start as a service, publish on the tailnet, check it answers.</div>`
          : `<div class="card-about">Atlas can't install it there itself (${esc(p.reason)}), so it records where the app runs.</div>`;
        $('#plan-line').innerHTML = how;
        form.elements.url.closest('label').hidden = !!p.installable;
        form.elements.port.closest('label').hidden = !p.installable || p.kind !== 'ssh';
        if (p.installable && p.manifest?.port && !form.elements.port.value) form.elements.port.value = p.manifest.port;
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
    if (gmailRoute(location.hash)) gmail.refresh();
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
      $('#cred-note').innerHTML = `<div class="check"><div class="card-about">${conn.secret ? 'Replaces the stored credential. ' : ''}Stored encrypted with your age key in data-atlas; never shown again. Hand it to devices with "Devices".${v.source === 'signin' ? ' Google needs http://127.0.0.1:' + (live.ports?.atlas || 4700) + '/api/conn/google/callback as an allowed redirect URI of the client.' : ''}</div></div>`;
    },
    onSave(v) {
      if (v.source === 'signin') {
        if (gmailRoute(location.hash)) sessionStorage.setItem('gmail-signin-return', location.hash);
        location.href = '/api/conn/google/start?id=' + encodeURIComponent(conn.id);
        return;
      }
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
function connectionDevices(conn, handOverHere = false) {
  const devices = knownDevices().filter((d) => !d.missing);
  const initial = (handOverHere && devices.find(d => d.self)) || devices[0];
  openDialog({
    title: `${conn.name} on devices`,
    okText: 'Do it',
    fields: [
      { name: 'device', label: 'Device', type: 'select', options: devices.map((d) => [d.id, deviceName(d.id) + ((conn.handedTo || []).includes(d.id) ? ' · has it' : '')]), value: initial?.id },
      { name: 'action', label: 'Action', type: 'select', options: [['handover', 'Hand over'], ['takeback', 'Take back']], value: 'handover' },
      { name: 'dev-note', type: 'html' },
    ],
    onChange(v, form, target) {
      if (target?.name === 'device' || !target) form.elements.action.value = !target && handOverHere ? 'handover' : (conn.handedTo || []).includes(v.device) ? 'takeback' : 'handover';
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
  if (d.copyPath) {
    if (!navigator.clipboard) return toast('Select the path and copy it manually.',true);
    navigator.clipboard.writeText(d.copyPath).then(() => toast('Path copied'), () => toast('Select the path and copy it manually.',true));
    return;
  }
  if (d.openRepo) {
    b.disabled = true;
    post('/api/repo-locations/open',{id:d.openRepo}).catch(e => toast(e.message,true)).finally(() => { b.disabled = false; });
    return;
  }
  if (d.setupPeer) {
    b.disabled = true;
    return post('/api/handovers/setup', {target:d.setupPeer})
      .then(async ({adoption,device}) => {
        if (adoption?.choices) {
          await showLyraChoices(b,adoption.choices,device);
          return;
        }
        if (adoption?.error) toast('Peer ready. Lyra: '+adoption.error,true);
        else toast(adoption?.owner ? 'Peer ready. Lyra adopted on '+deviceName(adoption.owner) : 'Peer identity and routes verified');
        await load(true);
      })
      .catch(error => toast(error.message,true))
      .finally(() => { b.disabled = false; });
  }
  if (d.lyraAdopt !== undefined) return adoptExistingLyra(b,d.lyraAdopt);
  if (d.directorTarget || d.directorRetry !== undefined) {
    b.disabled = true;
    const target = d.directorTarget;
    post('/api/director/' + (target ? 'move' : 'retry'), target ? { target } : {})
      .catch(error => toast(error.message, true))
      .finally(() => { b.disabled = false; load(true).catch(() => {}); });
    return;
  }
  if (d.lyraPrepare !== undefined || d.lyraPublish !== undefined)
    return post('/api/handovers/' + (d.lyraPrepare !== undefined ? 'prepare-local' : 'publish-lyra'), {})
      .then(() => load()).catch(error => toast(error.message, true));
  if (d.acquireApp) return handover(d.acquireApp, undefined, undefined, d.owner);
  if (d.transferApp) return handover(d.transferApp, d.retry);
  if (d.returnApp) return handover(d.returnApp, null, d.transfer);
  if (d.gmailRefresh !== undefined) { gmail.refresh(); load().catch(() => {}); }
  else if (d.gmailApp) gmail.toggle(d.account, d.gmailApp);
  else if (d.gmailDevice !== undefined) connectionDevices(reg.connections.find(c => c.id === 'google'), true);
  else if (d.installApp !== undefined) install(d.installApp || null, d.device || null);
  else if (d.openDesktop || d.startApp) {
    b.disabled = true;
    const request = d.openDesktop ? post('/api/run/open-desktop', { id: d.openDesktop }) : post(`/api/run/${encodeURIComponent(d.startApp)}/start`);
    request.then(() => toast(d.openDesktop ? 'Opened' : 'Start requested')).catch(e => toast(e.message, true))
      .finally(() => { b.disabled = false; if (d.startApp) Promise.allSettled([load(true), loadData()]); });
  }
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
  else if (d.addContract !== undefined) editContract(null);
  else if (d.editContract) editContract(d.editContract);
  else if (d.checkContracts !== undefined) {
    b.disabled = true;
    loadContracts(true).then(() => toast('Contracts checked')).catch((e) => toast(e.message, true)).finally(() => { b.disabled = false; });
  }
  else if (d.addPlace !== undefined) editPlace();
  else if (d.editPlace) editPlace(Number(d.editPlace));
  else if (d.noteRepo) {
    openDialog({
      title: d.noteRepo, fields: [{ name: 'note', label: 'Ground truth for', value: reg.repoNotes?.[d.noteRepo] || '' }],
      onSave(v) { reg.repoNotes ||= {}; if (v.note) reg.repoNotes[d.noteRepo] = v.note; else delete reg.repoNotes[d.noteRepo]; save('Saved'); },
    });
  } else if (d.saveData !== undefined) {
    b.disabled = true;
    post('/api/data/save', {}).then((j) => toast(j.same ? 'Nothing new to save' : 'Saved to GitHub')).catch((e) => toast(e.message, true))
      .finally(() => { b.disabled = false; loadData().catch(() => {}); });
  } else if (d.restartApp) {
    b.disabled = true;
    post(`/api/run/${d.restartApp}/restart`).then(() => toast(`${d.restartApp} restarted`)).catch((e) => toast(e.message, true))
      .finally(() => setTimeout(() => loadData().catch(() => {}), 2000));
  } else if (d.deployNow !== undefined) {
    b.disabled = true;
    post('/api/run/deploy').then((j) => toast(j.result === 'current' ? 'Already the newest version' : `Deploy: ${j.result}`)).catch((e) => toast(e.message, true))
      .finally(() => loadData().catch(() => {}));
  } else if (d.showHistory !== undefined) {
    ui.histApp = $('#hist-app')?.value || '';
    fetch('/api/data/history?app=' + encodeURIComponent(ui.histApp)).then((r) => r.json()).then((j) => { hist = { app: ui.histApp, rows: j.history || [] }; ui.mirrorSha = ''; render(); });
  } else if (d.mirrorSteps) {
    ui.mirrorSha = d.mirrorSteps;
    render();
  } else if (d.restore) {
    if (!confirm(`Take ${hist.app}'s data back to ${d.restore.slice(0, 7)}? Atlas saves what is there now first, stops the app if it runs it, and starts it again after.`)) return;
    b.disabled = true;
    post('/api/data/restore', { app: hist.app, commit: d.restore }).then(() => { toast(`${hist.app} restored`); hist = null; }).catch((e) => toast(e.message, true))
      .finally(() => loadData().catch(() => {}));
  } else if (b.id === 'refresh') {
    refreshRepos();
    b.disabled = true;
    if (gmailRoute(location.hash)) gmail.refresh();
    load(true).then(() => toast('Checked again')).finally(() => { b.disabled = false; });
  }
});

// Selecting in the contracts graph: a node lights what it touches, a line or a row shows its contract.
document.addEventListener('click', (e) => {
  if (e.target.closest('button, dialog')) return;
  const t = e.target.closest('[data-sel-node], [data-sel-contract], [data-clear-sel]');
  if (!t) return;
  e.preventDefault();
  const { selNode, selContract } = t.dataset;
  if (selNode) ui.sel = ui.sel?.node === selNode ? null : { node: selNode };
  else if (selContract) ui.sel = ui.sel?.contract === selContract ? null : { contract: selContract };
  else ui.sel = null;
  render();
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'repo-filter') { ui.repoFilter = e.target.value; render(); }
});

refreshRepos();
const signinReturn = sessionStorage.getItem('gmail-signin-return');
sessionStorage.removeItem('gmail-signin-return');
if (location.hash === '#connections' && signinReturn && gmailRoute(signinReturn))
  history.replaceState(null, '', signinReturn);
if (gmailRoute(location.hash)) gmail.refresh();
load().then(() => Promise.allSettled([loadContracts(), loadData()])).catch((e) => { if (!gmailRoute(location.hash) && currentView() !== 'repos') viewBody.innerHTML = `<p class="sub danger-text">Atlas's server did not answer (${esc(e.message)}).</p>`; });
setInterval(() => { if (!dlg.open && !$('[data-lyra-choices]') && !$('[data-setup-peer]:disabled'))
  load().then(() => Promise.all([loadContracts(), loadData()])).catch(() => {}); }, 30_000);
