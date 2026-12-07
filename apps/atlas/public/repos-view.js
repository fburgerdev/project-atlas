// Atlas UI: the Repos view. Which repo is held by whom (shared or alone), since when, and who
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

export function reposView() {
  const head = `<div class="page-head">
      <div><h1>Repos</h1><p class="sub">Who works in which repo right now. Many threads share a repo; a turn that needs it quiet takes it alone, after the others, and nobody new starts meanwhile. The vault takes one at a time. A holder that stops checking in (every 30 s) loses its lease after two minutes. Worktrees and merges are still Hestia's.</p></div>
    </div>`;
  if (error) return head + `<p class="sub danger-text">Could not read the leases (${esc(error)}).</p>`;
  if (!state) return head + '<p class="sub">Loading…</p>';
  if (!state.repos.length) return head + '<p class="sub">No repo is held right now.</p>';
  const rows = state.repos.flatMap((r) => {
    const first = (i) => (i === 0 ? `<td><b>${esc(r.repo)}</b>${r.solo ? ' <span class="ui-label">one at a time</span>' : ''}</td>` : '<td></td>');
    const held = r.held.map((l, i) => `<tr>${first(i)}<td>${who(l)}</td><td>${l.kind === 'exclusive' ? 'alone' : 'shared'}</td><td>${esc(since(l.since))}</td><td class="muted" title="${esc(l.path)}">${esc(l.path.split(/[\\/]/).slice(-2).join('/'))}</td></tr>`);
    const waiting = r.waiting.map((l, i) => `<tr class="muted">${first(r.held.length + i)}<td>${who(l)}</td><td>waits${l.kind === 'exclusive' ? ' to be alone' : ''} · ${l.position}.</td><td>${esc(since(l.since))}</td><td></td></tr>`);
    return [...held, ...waiting];
  }).join('');
  return head + `<table><thead><tr><th>Repo</th><th>Held by</th><th>Form</th><th>Since</th><th>Folder</th></tr></thead><tbody>${rows}</tbody></table>`;
}
