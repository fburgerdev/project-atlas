import { mountFrame } from './lib-ui/frame.js';
const view = document.querySelector('#view');
const feedback = document.querySelector('#feedback');
const embedded = location.pathname.startsWith('/talos/');
let inventory = [];
let policy;
let retired = true;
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
  if (!policy) { document.querySelector('#policies').textContent = 'Merge settings unavailable.'; return; }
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
  if (retired) return ['idle', '○'];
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
const pane = document.querySelector('#detail');
const plans = document.querySelector('#plans');
const settings = document.querySelector('#settings');
let beforeSettings = '';
let lastSelected = '';
let listScroll = 0;
const workspace = document.scrollingElement;
function route() {
  try { return decodeURIComponent(location.hash.slice(1)); } catch { return location.hash.slice(1); }
}
function render() {
  const id = route();
  settings.hidden = retired || id !== 'settings';
  plans.hidden = !settings.hidden;
  if (!settings.hidden) return;
  const selected = inventory.find(p => p.id === id);
  const historyView = id === 'history' || ['merged','superseded'].includes(selected?.status);
  const destination = historyView ? '#history' : '#';
  document.querySelectorAll('nav a').forEach(a => a.setAttribute('aria-current', a.getAttribute('href') === destination ? 'page' : 'false'));
  view.replaceChildren(el('h1', historyView ? 'Build history' : retired ? 'Saved plans' : 'Active plans'));
  const rows = inventory.filter(p => p.status !== 'deleted' && ['merged','superseded'].includes(p.status) === historyView);
  if (!rows.length) view.append(el('p', historyView ? 'No completed plans yet.' : retired ? 'No saved plans.' : 'No active plans.'));
  for (const p of rows) {
    const [kind, symbol] = state(p);
    const icon = el('span', symbol); icon.className = 'symbol ' + kind;
    icon.setAttribute('role','img'); icon.setAttribute('aria-label',kind);
    const rowLink = planLink(p.id);
    rowLink.dataset.id = p.id;
    rowLink.replaceChildren(icon, el('span',el('strong',p.title),el('small',p.repo)),el('small',p.reason || p.step));
    if (p === selected) rowLink.setAttribute('aria-current','true');
    const row = el('article', rowLink);
    if (!retired && p.canMerge) row.append(control('Merge',p,'merge'));
    view.append(row);
  }
  pane.hidden = !id || id === 'history';
  if (pane.hidden) return;
  const back = link('← Back', destination); back.className = 'back';
  pane.replaceChildren(back);
  if (!selected || selected.status === 'deleted') { pane.append(el('h1',selected ? 'Plan deleted' : 'Plan unavailable')); return; }
  pane.append(el('h1',selected.title),el('p',selected.repo + ' · ' + selected.step + (retired ? '' : ' · Next move: ' + selected.next)));
  if (!retired && selected.canMerge) pane.append(control('Merge',selected,'merge'));
  renderDetail(selected,pane);
}
function renderDetail(p, view) {
  const section = (title, content) => view.append(el('h2', title), content);
  if (!retired && policy) view.append(el('p', 'Merge policy · ' + modeLabel(policy.overrides[p.repo] || policy.default)));
  if (p.source) view.append(conversation('Source Hestia conversation', p.source));
  section(p.status === 'draft' ? 'Saved Markdown' : 'Approved Markdown', el('pre', p.markdown || ''));
  if (p.orderReason) section('Effective order', el('p', p.orderReason));
  if (p.dependencies.length) view.append(el('ul', ...p.dependencies.map(d => el('li', planLink(d), p.status === 'draft' ? ' · proposed' : p.waiting.includes(d) ? ' · unsatisfied' : ' · merged'))));
  for (const old of retired ? [] : p.deleted || []) view.append(control('Continue without ' + (inventory.find(x => x.id === old)?.title || old), p, 'waive', { predecessor: old }));
  if (!retired && p.canDelete) {
    const affected = inventory.filter(x => x.status === 'queued' && x.dependencies.includes(p.id));
    if (affected.length) view.append(el('p', 'Deleting this plan holds ', ...affected.flatMap((x,i) => [i ? ', ' : '', planLink(x.id)]), ' for your decision.'));
    view.append(control('Delete', p, 'delete'));
  }
  for (const old of retired ? [] : p.replaced) view.append(control('Accept replacement for ' + (inventory.find(x => x.id === old)?.title || old), p, 'confirm', { predecessor: old }));
  if (p.replaces) view.append(el('p', 'Replaces ', planLink(p.replaces)));
  if (p.replacedBy) view.append(el('p', 'Replaced by ', planLink(p.replacedBy)));
  if (!retired && p.builder && ['decision', 'stuck'].includes(p.status)) {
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
    if (!retired && p.status === 'preserved') view.append(control('Resume preserved item', p, 'resume'));
    if (!retired && p.status === 'reconcile') view.append(control('Recheck merge evidence', p, 'verify'));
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
    retired = data.retired !== false;
    document.querySelector('#frame-settings').hidden = retired;
    document.querySelector('nav a[href="#"]').textContent = retired ? 'Saved plans' : 'Active plans';
    feedback.textContent = retired ? 'Talos is retired. Copy implementation plans from Hestia into Codex.'
      : data.owner ? '' : 'Build execution is waiting for device ownership.';
    const current = JSON.stringify([data.plans, data.policy, retired]);
    if (current !== previous) {
      const changedSettings = JSON.stringify([policy, inventory.map(p => p.repo)]) !== JSON.stringify([data.policy, data.plans.map(p => p.repo)]);
      const active = document.activeElement;
      const region = pane.contains(active) ? pane : view.contains(active) ? view : null;
      const selection = active.tagName === 'TEXTAREA' ? [active.selectionStart, active.selectionEnd] : null;
      const top = pane.scrollTop;
      previous = current; inventory = data.plans; policy = data.policy;
      if (changedSettings) renderPolicy();
      render();
      pane.scrollTop = top;
      if (region) {
        const next = [...region.querySelectorAll('button, a, textarea')].find(e =>
          e.tagName === active.tagName && e.textContent === active.textContent && e.getAttribute('href') === active.getAttribute('href'));
        if (next) {
          next.focus({preventScroll:true});
          if (selection) next.setSelectionRange(...selection);
        }
      }
    }
  } catch (e) { feedback.textContent = e.message; throw e; }
}
view.addEventListener('click', e => {
  const row = e.target.closest('a[data-id]');
  if (row) { lastSelected = row.dataset.id; listScroll = workspace.scrollTop; }
});
function backFromSettings() { location.hash = beforeSettings; }
settings.querySelector('.back').onclick = backFromSettings;
addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('#frame-logo').getAttribute('aria-expanded') === 'true' && matchMedia('(max-width:700px)').matches) return;
  if (!settings.hidden) backFromSettings();
  else if (!pane.hidden) pane.querySelector('.back').click();
});
addEventListener('hashchange', e => {
  const fromSettings = new URL(e.oldURL).hash === '#settings';
  render();
  if (!settings.hidden) settings.querySelector('.back').focus();
  else if (fromSettings) document.querySelector('#frame-settings').focus();
  else if (!pane.hidden) { pane.scrollTop = 0; pane.querySelector('.back').focus(); }
  else {
    workspace.scrollTop = listScroll;
    view.querySelector('a[data-id="' + CSS.escape(lastSelected) + '"]')?.focus({preventScroll:true});
  }
});
mountFrame({app:'Talos', refresh, settings() {
  if (!retired && route() !== 'settings') { beforeSettings = location.hash; location.hash = 'settings'; }
}});
await refresh().catch(() => {});
setInterval(() => refresh().catch(() => {}), 5000);
