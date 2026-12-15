// The conversation and composer stay mounted while its owner refreshes.
export function suggestionPanel(h, thread, api, applied, report) {
  const { source, ids, history } = thread.suggestion;
  const calendar = source === 'calendar';
  const options = calendar ? [['private','Personal calendar'],[':work','Work calendar without a project']] :
    [['personal','Add as personal'],['work','Add as work'],['later','Suggest again in 30 days']];
  const url = '/api/threads/' + thread.id + '/suggestions';
  const panel = h('section', { class: 'suggestions', 'aria-label': calendar ? 'Calendar assignments' : 'Suggested contacts' });
  const note = text => h('p', { class: 'card-to' }, text);
  const receipts = history.map(r => note(r.ids.length + ' · ' +
    (r.label || options.find(([value]) => value === r.decision)?.[1] || 'Assigned to Athena')));
  const content = h('div', {});
  panel.append(...receipts, content);

  async function load() {
    if (!ids.length || thread.state === 'done') {
      content.replaceChildren(note(!ids.length ? 'No suggestions left in this batch.' : 'Closed without applying the remaining suggestions.'));
      return;
    }
    content.replaceChildren(note('Checking with ' + (calendar ? 'Chronos' : 'Hermes') + '…'));
    let result;
    try { result = await api('GET', url); }
    catch (error) {
      content.replaceChildren(note(error.message), h('button', { type:'button', class:'btn', onclick:load }, 'Retry'));
      return;
    }
    const { rows, targets = [] } = result;
    if (!rows.length) { content.replaceChildren(note('These suggestions are no longer pending.')); return; }
    const selected = new Set();
    const list = h('div', { class: 'organize-list' });
    const choices = [...options, ...targets.map(t => [t.id, t.title])];
    const pick = h('select', { class:'select', 'aria-label':'Decision', onchange:changed },
      h('option', { value:'' }, calendar ? 'Choose a destination…' : 'Choose a decision…'),
      choices.map(([value, name]) => h('option', { value }, name)));
    let busy = false;
    const apply = h('button', { type:'button', class:'btn', disabled:true, onclick:async () => {
      if (busy || !pick.value || !selected.size) return;
      busy = true;
      changed();
      try {
        const response = await api('POST', url, { ids:[...selected], decision:pick.value, ...(result.revision && {revision:result.revision}) });
        applied(response.thread);
      } catch (error) { report(error.message); await load(); }
    } }, 'Apply');
    function changed() {
      apply.textContent = selected.size ? 'Apply to ' + selected.size : 'Apply';
      apply.disabled = busy || thread.state !== 'ready' || !pick.value || !selected.size;
    }
    for (const row of rows) {
      const target = targets.find(t => t.id === row.suggestion);
      const info = calendar ? [row.start, target && 'Suggested ' + target.title] :
        [row.identity, row.count + (row.count === 1 ? ' message' : ' messages')];
      list.append(h('label', {}, h('input', { type:'checkbox', onchange:e => {
        if (e.target.checked) selected.add(row.id); else selected.delete(row.id);
        changed();
      } }), h('span', {}, row.title, h('small', {}, info.filter(Boolean).join(' · ')))));
    }
    content.replaceChildren(note('Select items to decide together, or discuss them below.'), list,
      h('div', { class:'organize-controls' }, pick, apply));
  }
  load();
  return panel;
}
