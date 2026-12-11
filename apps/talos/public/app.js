const view = document.querySelector('#view');
const feedback = document.querySelector('#feedback');
const embedded = location.pathname.startsWith('/talos/');
let inventory = [];
let policy;
const answers = new Map();
const modeLabel = mode => ({ auto: 'Auto', manual: 'Manual', inherit: 'Inherit' })[mode];
const el = (tag, ...children) => {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
};
const link = (text, href) => { const a = el('a', text); a.href = href; return a; };
const planLink = id => link(inventory.find(p => p.id === id)?.title || id, '#' + encodeURIComponent(id));
const conversation = (title, id) => link(title, (embedded ? '/' : '/conversation') + '?thread=' + encodeURIComponent(id));
function renderPolicy() {
  const settings = document.querySelector('#settings');
  settings.hidden = !policy;
  if (!policy) return;
  const form = document.querySelector('#policies');
  const repos = new Set([...Object.keys(policy.overrides), ...inventory.map(p => p.repo)]);
  form.replaceChildren(...[null, ...[...repos].sort()].map(repo => {
    const select = el('select');
    const selected = repo ? policy.overrides[repo] || 'inherit' : policy.default;
    for (const mode of repo ? ['inherit','auto','manual'] : ['auto','manual']) {
      const option = el('option', mode === 'inherit' ? 'Inherit (' + modeLabel(policy.default) + ')' : modeLabel(mode));
      option.value = mode; select.append(option);
    }
    select.value = selected;
    select.onchange = async () => {
      select.disabled = true;
      try {
        const r = await fetch('/api/talos/policy', { method:'POST', headers:{ 'Content-Type':'application/json' },
          body:JSON.stringify({repo:repo || undefined, mode:select.value}) });
        if (!r.ok) throw Error((await r.json()).error);
        await refresh();
      } catch (e) { select.value = selected; feedback.textContent = e.message; }
      finally { select.disabled = false; }
    };
    return el('label', repo || 'Default across repositories', select);
  }));
}
function state(p) {
  if (['merged', 'superseded'].includes(p.status)) return ['completed', '✓'];
  if (p.status === 'draft' || (p.status === 'queued' && !p.waiting.length)) return ['idle', '○'];
  if (p.status === 'building' && !['Florian', 'GitHub Actions'].includes(p.next) && !p.reason) return ['working', '◉'];
  return ['waiting', '◷'];
}
function control(title, p, name, data = {}) {
  const button = el('button', title);
  button.className = 'ui-button';
  button.onclick = async () => {
    if (name === 'delete') {
      const affected = inventory.filter(x => x.dependencies.includes(p.id) && x.status === 'queued').map(x => x.title);
      if (!confirm('Delete “' + p.title + '”?' + (affected.length ? '\nWaiting for your decision afterwards: ' + affected.join(', ') : ''))) return;
    }
    button.disabled = true;
    try {
      const r = await fetch('/api/talos/plans/' + encodeURIComponent(p.id) + '/' + name, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(typeof data === 'function' ? data() : data),
      });
      if (!r.ok) throw Error((await r.json()).error);
      await refresh();
    } catch (e) { feedback.textContent = e.message; }
    finally { button.disabled = false; }
  };
  return button;
}
function render() {
  const id = location.hash.slice(1);
  const expanded = new Set([...view.querySelectorAll('details[open]')].map(d => d.dataset.id));
  view.replaceChildren();
  document.querySelectorAll('nav a').forEach(a => a.setAttribute('aria-current', a.hash.slice(1) === id ? 'page' : 'false'));
  if (!id || id === 'history') {
    const history = id === 'history';
    const rows = inventory.filter(p => p.status !== 'deleted' && ['merged','superseded'].includes(p.status) === history);
    view.append(el('h1', history ? 'Build history' : 'Active plans'));
    if (!rows.length) { view.append(el('p', history ? 'No completed plans yet.' : 'No active plans.')); return; }
    for (const p of rows) {
      const [kind, symbol] = state(p);
      const icon = el('span', symbol); icon.className = 'symbol ' + kind;
      icon.setAttribute('role', 'img'); icon.setAttribute('aria-label', kind);
      const title = el('span', el('strong', p.title), el('small', p.repo));
      const summary = el('summary', icon, title, el('span', p.reason || p.step));
      const detail = el('div'); detail.className = 'detail';
      const disclosure = el('details', summary, detail); disclosure.dataset.id = p.id;
      const fill = () => { if (disclosure.open && !detail.childElementCount) renderDetail(p, detail); };
      disclosure.open = expanded.has(p.id); fill(); disclosure.ontoggle = fill;
      const row = el('article', disclosure);
      if (p.canMerge) row.append(control('Merge', p, 'merge'));
      view.append(row);
    }
    return;
  }
  const p = inventory.find(p => p.id === id);
  if (!p || p.status === 'deleted') { view.append(el('h1', p ? 'Plan deleted' : 'Plan unavailable'), link('Active plans', '#')); return; }
  view.append(link('← Active plans', '#'), el('h1', p.title), el('p', p.repo + ' · ' + p.step + ' · Next move: ' + p.next));
  renderDetail(p, view);
}
function renderDetail(p, view) {
  const section = (title, content) => view.append(el('h2', title), content);
  if (policy) view.append(el('p', 'Merge policy · ' + modeLabel(policy.overrides[p.repo] || policy.default)));
  if (p.source) view.append(conversation('Source Hestia conversation', p.source));
  section(p.status === 'draft' ? 'Saved Markdown' : 'Approved Markdown', el('pre', p.markdown || ''));
  if (p.orderReason) section('Effective order', el('p', p.orderReason));
  if (p.dependencies.length) view.append(el('ul', ...p.dependencies.map(d => el('li', planLink(d), p.status === 'draft' ? ' · proposed' : p.waiting.includes(d) ? ' · unsatisfied' : ' · merged'))));
  for (const old of p.deleted || []) view.append(control('Continue without ' + (inventory.find(x => x.id === old)?.title || old), p, 'waive', { predecessor: old }));
  if (p.canDelete) {
    const affected = inventory.filter(x => x.status === 'queued' && x.dependencies.includes(p.id));
    if (affected.length) view.append(el('p', 'Deleting this plan holds ', ...affected.flatMap((x,i) => [i ? ', ' : '', planLink(x.id)]), ' for your decision.'));
    view.append(control('Delete', p, 'delete'));
  }
  for (const old of p.replaced) view.append(control('Accept replacement for ' + (inventory.find(x => x.id === old)?.title || old), p, 'confirm', { predecessor: old }));
  if (p.replaces) view.append(el('p', 'Replaces ', planLink(p.replaces)));
  if (p.replacedBy) view.append(el('p', 'Replaced by ', planLink(p.replacedBy)));
  if (p.builder && ['decision', 'stuck'].includes(p.status)) {
    const input = el('textarea');
    input.rows = 3;
    input.value = answers.get(p.id) || '';
    input.oninput = () => answers.set(p.id, input.value);
    section('Reply to the builder', el('label', 'Decision or resolved obstacle ', input));
    view.append(control('Resume builder', p, 'answer', () => ({answer: input.value})));
  }
  if (p.workers.length) section('Builder and workers', el('ul', ...p.workers.map(w => el('li', conversation(w.title, w.id), ' · ' + w.step, el('small', w.branch || p.branch || 'Branch pending')))));
  if (p.legacy) {
    section('Legacy batch and recovery', el('pre', JSON.stringify(p.legacy, null, 2)));
    if (p.legacy.builder) view.append(conversation('Original builder ' + p.legacy.builder, p.legacy.builder));
    if (p.status === 'preserved') view.append(control('Resume preserved item', p, 'resume'));
    if (p.status === 'reconcile') view.append(control('Recheck merge evidence', p, 'verify'));
  }
  if (p.evidence || p.candidate) section('CI and merge evidence', el('pre', JSON.stringify(p.evidence || p.candidate, null, 2)));
  section('Activity', el('ol', ...p.activity.map(a => {
    const row = el('li', el('small', new Date(a.at).toLocaleString()), a.step, el('div', a.detail || ''));
    row.className = 'event'; return row;
  })));
}
let previous;
async function refresh() {
  try {
    const r = await fetch('/api/talos/plans');
    if (!r.ok) throw Error('Cannot reach the Hestia executor (' + r.status + ').');
    const data = await r.json();
    feedback.textContent = data.owner ? '' : 'Build execution is waiting for device ownership.';
    const current = JSON.stringify([data.plans, data.policy]);
    if (current !== previous) {
      const changedSettings = JSON.stringify([policy, inventory.map(p => p.repo)]) !== JSON.stringify([data.policy, data.plans.map(p => p.repo)]);
      const active = document.activeElement;
      const planId = active.closest('article')?.querySelector('details')?.dataset.id;
      const inView = view.contains(active);
      const selection = active.tagName === 'TEXTAREA' ? [active.selectionStart, active.selectionEnd] : null;
      previous = current; inventory = data.plans; policy = data.policy;
      if (changedSettings) renderPolicy();
      render();
      if (inView) {
        const scope = planId ? [...view.querySelectorAll('article')].find(row => row.querySelector('details').dataset.id === planId) : view;
        const next = [...(scope?.querySelectorAll('summary, button, a, textarea') || [])].find(e =>
          e.tagName === active.tagName && e.textContent === active.textContent && e.getAttribute('href') === active.getAttribute('href'));
        if (next) {
          next.focus({preventScroll:true});
          if (selection) next.setSelectionRange(...selection);
        }
      }
    }
  } catch (e) { feedback.textContent = e.message; }
}
addEventListener('hashchange', render);
await refresh();
setInterval(refresh, 5000);
