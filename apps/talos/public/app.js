const view = document.querySelector('#view');
const feedback = document.querySelector('#feedback');
const embedded = location.pathname.startsWith('/talos/');
let inventory = [];
const el = (tag, ...children) => {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
};
const link = (text, href) => { const a = el('a', text); a.href = href; return a; };
const planLink = id => link(inventory.find(p => p.id === id)?.title || id, '#' + encodeURIComponent(id));
const conversation = (title, id) => link(title, (embedded ? '/' : '/conversation') + '?thread=' + encodeURIComponent(id));
function section(title, content) { view.append(el('h2', title), content); }
function control(title, p, name, data = {}) {
  const button = el('button', title);
  button.className = 'ui-button';
  button.onclick = async () => {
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
  view.replaceChildren();
  document.querySelectorAll('nav a').forEach(a => a.setAttribute('aria-current', a.hash.slice(1) === id ? 'page' : 'false'));
  if (!id || id === 'history') {
    const history = id === 'history';
    const rows = inventory.filter(p => ['merged','superseded'].includes(p.status) === history);
    view.append(el('h1', history ? 'Build history' : 'Active plans'));
    if (!rows.length) { view.append(el('p', history ? 'No completed plans yet.' : 'No active builds. Approve a plan in Hestia to start one.')); return; }
    const table = el('table', el('thead', el('tr', ...['Plan / repository','Current step','Waiting for','Next move'].map(t => el('th', t)))));
    const body = el('tbody');
    for (const p of rows) {
      const repo = el('small', p.repo); repo.className = 'repo';
      body.append(el('tr', el('td', planLink(p.id), repo), el('td', p.step), el('td', p.reason || '—'), el('td', p.next)));
    }
    table.append(body);
    const wrap = el('div', table); wrap.className = 'scroll'; view.append(wrap);
    return;
  }
  const p = inventory.find(p => p.id === id);
  if (!p) { view.append(el('h1', 'Plan unavailable'), link('Active plans', '#')); return; }
  view.append(link('← Active plans', '#'), el('h1', p.title), el('p', p.repo + ' · ' + p.step + ' · Next move: ' + p.next));
  if (p.source) view.append(conversation('Source Hestia conversation', p.source));
  section('Approved Markdown', el('pre', p.markdown));
  section('Effective order', el('p', p.orderReason));
  if (p.dependencies.length) view.append(el('ul', ...p.dependencies.map(d => el('li', planLink(d), p.waiting.includes(d) ? ' · unsatisfied' : ' · merged'))));
  for (const old of p.replaced) view.append(control('Accept replacement for ' + (inventory.find(x => x.id === old)?.title || old), p, 'confirm', { predecessor: old }));
  if (p.replaces) view.append(el('p', 'Replaces ', planLink(p.replaces)));
  if (p.replacedBy) view.append(el('p', 'Replaced by ', planLink(p.replacedBy)));
  if (p.builder && ['decision', 'stuck'].includes(p.status)) {
    const input = el('textarea');
    input.rows = 3;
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
    const current = JSON.stringify(data.plans);
    if (current !== previous) { previous = current; inventory = data.plans; render(); }
  } catch (e) { feedback.textContent = e.message; }
}
addEventListener('hashchange', render);
await refresh();
setInterval(refresh, 5000);
