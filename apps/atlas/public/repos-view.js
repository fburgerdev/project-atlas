// Workspace Git locations and active leases. Which repo is held by whom, since when, and who
// waits, from GET /api/leases (leases.mjs). Hestia's threads and its brain update take a
// lease whenever they take a repo; a lease not renewed for two minutes expires.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = null; // { at, repos: [{ repo, solo, mode, held, waiting }] }
let error = '';

export async function loadLeases() {
  try {
    const res = await fetch('/api/leases');
    if (!res.ok) throw new Error('leases ' + res.status);
    state = await res.json();
    error = '';
  } catch (e) { error = e.message; }
}

function since(iso) {
  const m = (Date.now() - new Date(iso)) / 60000;
  const t = new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return m < 1 ? `${t} · just now` : m < 60 ? `${t} · ${Math.round(m)} min` : `${t} · ${Math.round(m / 60)} h`;
}

const who = (l) => `${esc(l.holder.label || l.holder.id)} <span class="ui-label">${esc(l.holder.app)}</span>`;

let reports = [];
let locationsError = false;
let request = 0;

export async function loadLocations(refresh) {
  const generation = ++request;
  async function read(query) {
    const response = await fetch('/api/repo-locations' + query, {cache:'no-store',signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw Error();
    return response.json();
  }
  let local;
  try { local = await read(''); }
  catch {
    if (generation === request) { reports = []; locationsError = true; refresh(); }
    return;
  }
  if (generation !== request) return;
  locationsError = false;
  reports = [local,...local.peers.map(device => ({device,loading:true}))];
  refresh();
  await Promise.all(local.peers.map(async (device,i) => {
    const report = await read('?device=' + encodeURIComponent(device)).catch(() => ({device}));
    if (generation !== request) return;
    reports[i+1] = report;
    refresh();
  }));
}

const titles = {app:'App code',data:'Workspace data',echo:'Echo'};
function githubLink(name) {
  if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(name) || /\/\.{1,2}$/.test(name)) return '';
  return `<a class="source-link" href="https://github.com/${esc(name)}" target="_blank" rel="noopener noreferrer">github.com/${esc(name)} <span aria-hidden="true">↗</span></a>`;
}

export function locationCards(devices, deviceName = id => id, loading = '') {
  const here = devices[0];
  if (!here) return loading || '<p class="sub">Checking repository locations…</p>';
  const rows = Object.entries(titles).map(([id,title]) => {
    const github = devices.find(d => d.director)?.repos?.[id]?.github || here.repos[id]?.github;
    const copies = devices.map((device,i) => {
      const copy = device.repos?.[id];
      const label = i === 0 ? 'This device' : deviceName(device.device);
      const name = i === 0 ? 'This device · ' + deviceName(device.device) : label;
      const inactive = copy?.available && device.director === false && id !== 'app';
      const active = device.director && id !== 'app' ? '<span class="repo-director">Director</span>' :
        inactive ? '<span class="sub">Inactive for publication</span>' : '';
      const publisher = devices.find(d => d.director);
      const note = inactive ? (publisher ? esc(deviceName(publisher.device)) + ' publishes this repository.' :
        'Publisher unverified.') + (id === 'data' ? ' This copy can be outdated. Local apps may still use files here.' :
        ' This cache can be outdated.') : '';
      const revision = copy?.revision ? `<code title="${esc(copy.revision)}">${esc(copy.revision.slice(0,8))}</code>` : '';
      const path = copy?.folder ? `<code class="repo-path">${esc(copy.folder)}</code>` : '';
      const additional = copy?.github && copy.github !== github ? githubLink(copy.github) : '';
      const hint = device.loading ? 'Checking…' : !copy ? 'Device unavailable' : !copy.available ? 'No local repository found' :
        !copy.revision ? (id === 'echo' ? 'No published snapshot yet' : 'No revision yet') : '';
      const actions = copy?.available ? `<div class="repo-actions">
          <button type="button" class="ui-quiet ui-small" data-copy-path="${esc(copy.folder)}" aria-label="Copy ${title} path on ${esc(label)}">Copy path</button>
          ${i === 0 && here.canOpen ? `<button type="button" class="ui-quiet ui-small" data-open-repo="${id}" aria-label="Open ${title} folder">Open folder</button>` : ''}
        </div>` : '';
      return `<div class="repo-copy"><div class="repo-info">
        <div class="repo-device">${esc(name)} ${active} ${revision}</div>${path}${additional}
        ${hint || note ? `<span class="sub">${[note,hint].filter(Boolean).join(" ")}</span>` : ''}</div>${actions}</div>`;
    }).join('');
    const browse = Number.isInteger(here.mnemoPort) ? ` <a href="http://127.0.0.1:${here.mnemoPort}/" target="_blank" rel="noopener">Browse files in Mnemo ↗</a>` : '';
    return `<section class="ui-card repo-location">
      <header><h2>${title}</h2>${githubLink(github) || '<span class="sub">No GitHub remote</span>'}</header>
      ${copies}
      ${id === 'echo' ? `<p class="repo-note">Echo uses a bare Git cache. Its folder contains Git objects.${browse}</p>` : ''}
    </section>`;
  }).join('');
  return '<div class="repo-locations">' + rows + '</div>';
}

export function reposView(deviceName, loading) {
  return `<header class="view"><div><h1>Repos</h1><p class="sub">GitHub and local copies for this workspace. The Director publishes data and Echo.</p></div></header>
    ${locationsError ? '<p class="sub danger-text">Could not read repository locations. Refresh to retry.</p>' : locationCards(reports,deviceName,loading)}
    <div class="section-head"><h2>Active leases</h2></div>
    <div id="lease-table">${leaseTable()}</div>`;
}

export function leaseTable() {
  if (error) return `<p class="sub danger-text">Could not read the leases (${esc(error)}).</p>`;
  if (!state) return '<p class="sub">Loading…</p>';
  if (!state.repos.length) return '<p class="sub">No repo is held right now.</p>';
  const rows = state.repos.flatMap((r) => {
    const first = (i) => (i === 0 ? `<td><b>${esc(r.repo)}</b>${r.solo ? ' <span class="ui-label">one at a time</span>' : ''}</td>` : '<td></td>');
    const held = r.held.map((l, i) => `<tr>${first(i)}<td>${who(l)}</td><td>${l.kind === 'exclusive' ? 'alone' : 'shared'}</td><td>${esc(since(l.since))}</td><td class="muted" title="${esc(l.path)}">${esc(l.path.split(/[\\/]/).slice(-2).join('/'))}</td></tr>`);
    const waiting = r.waiting.map((l, i) => `<tr class="muted">${first(r.held.length + i)}<td>${who(l)}</td><td>waits${l.kind === 'exclusive' ? ' to be alone' : ''} · ${l.position}.</td><td>${esc(since(l.since))}</td><td></td></tr>`);
    return [...held, ...waiting];
  }).join('');
  return `<table><thead><tr><th>Repo</th><th>Held by</th><th>Form</th><th>Since</th><th>Folder</th></tr></thead><tbody>${rows}</tbody></table>`;
}
