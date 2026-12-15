const escape = text => String(text ?? '').replace(/[&<>"']/g,char => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
})[char]);
const statuses = {
  connected:'Signed in', 'signed-out':'Needs sign-in', 'different-account':'Different account signed in',
  unavailable:'Could not check sign-in',
};

export function chatgptSettings(render, notify) {
  let state, selectedDevice, attempt, error = '', busy = false, revision = 0;
  let status = new Map();

  async function request(change) {
    const response = await fetch('/api/chatgpt',change
      ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(change)}
      : {cache:'no-store'});
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Could not load ChatGPT connections.');
    return result;
  }

  async function refresh() {
    const version = ++revision;
    try {
      const current = await request();
      if (version !== revision) return;
      state = current;
      if (![state.device,...state.peers].includes(selectedDevice)) selectedDevice = state.device;
      error = '';
      render();
      const device = selectedDevice;
      const rows = await Promise.all(state.accounts.map(async ({id}) => {
        try { return [id,await request({action:'status',id,device})]; }
        catch { return [id,{status:'unavailable'}]; }
      }));
      if (version !== revision) return;
      status = new Map(rows);
      if (attempt?.device === device && status.get(attempt.id)?.pending === false) attempt = null;
    } catch (reason) { if (version === revision) error = reason.message; }
    if (version === revision) render();
  }

  function option(value,label,current) {
    return `<option value="${escape(value)}"${value === current ? ' selected' : ''}>${escape(label)}</option>`;
  }

  function assignmentForm(action,label,choices,current) {
    return `<form data-chatgpt="${action}" class="row"><label>${label}
      <select name="id">${choices.map(([value,name])=>option(value,name,current)).join('')}</select>
      </label><button class="ui-small" ${busy ? 'disabled' : ''}>Save</button></form>`;
  }

  function view(byApp) {
    const heading = '<h2>ChatGPT</h2>';
    if (error) return heading + `<p role="status">${escape(error)}</p><button data-chatgpt-refresh>Retry</button>`;
    if (!state) return heading + '<p role="status">Loading ChatGPT connections…</p>';
    const accounts = state.accounts.map(row => [row.id,row.name]);
    const defaultName = accounts.find(([id])=>id===state.default)?.[1] ||
      (state.default === 'existing' ? 'Existing device sign-in' : 'No access');
    if (byApp) return heading + '<p>Hestia is the first app with Atlas ChatGPT assignments.</p>' +
      assignmentForm('default','Workspace default', [['existing','Existing device sign-in'],['none','No access'],...accounts],state.default) +
      assignmentForm('assign','Hestia', [['default','Use workspace default · ' + defaultName],['none','No access'],...accounts],state.assignment) +
      '<p><a href="#connections">Manage the ChatGPT accounts</a></p>';

    const rows = state.accounts.map(row => {
      const isDefault = state.default === row.id;
      const used = state.assignment === row.id || (state.assignment === 'default' && isDefault);
      const current = status.get(row.id);
      const stateLabel = current ? statuses[current.status] : 'Checking…';
      const disabled = busy ? 'disabled' : '';
      const button = (action,label) => `<button class="ui-small" data-chatgpt-action="${action}" data-id="${row.id}" ${disabled}>${label}</button>`;
      return `<tr><td><strong>${escape(row.name)}</strong><div class="card-about">${escape(row.email)}</div></td>
        <td>${[isDefault && 'Workspace default', used && 'Hestia'].filter(Boolean).join(' · ') || 'Unassigned'}</td>
        <td>${current?.pending ? 'Waiting for sign-in' : stateLabel}</td>
        <td><div class="row">${!current?.pending && ['signed-out','unavailable'].includes(current?.status) ? button('login','Sign in') : ''}
          ${current?.pending ? button('logout','Cancel sign-in') :
            ['connected','different-account'].includes(current?.status) ? button('logout','Sign out') : ''}
          ${button('remove','Remove')}</div></td></tr>`;
    }).join('');
    return heading + `<form class="row" data-chatgpt="add">
      <label>Name <input name="name" required maxlength="80"></label>
      <label>ChatGPT email <input name="email" type="email" required maxlength="254"></label>
      <button class="ui-primary" ${busy ? 'disabled' : ''}>Add ChatGPT account</button></form>
      ${rows ? `<div class="row"><label>Sign-in device <select data-chatgpt-device>${[state.device,...state.peers]
        .map(id=>option(id,id,selectedDevice)).join('')}</select></label><button data-chatgpt-refresh>Check sign-ins</button></div>
        <table><thead><tr><th>Account</th><th>Used by</th><th>Sign-in</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : ''}
      ${attempt ? `<p role="status">Use code <strong>${escape(attempt.code)}</strong> to <a href="https://auth.openai.com/codex/device"
        target="_blank" rel="noopener noreferrer">finish signing in to ChatGPT</a> on ${escape(attempt.device)}.</p>` : ''}`;
  }

  async function act(change) {
    if (busy) return;
    busy = true;
    try {
      const result = await request(change);
      if (result.code) {
        attempt = {...change,code:result.code};
        const poll = async () => {
          if (!attempt || attempt.code !== result.code) return;
          await refresh();
          if (attempt?.code === result.code) setTimeout(poll,4000);
        };
        setTimeout(poll,4000);
      } else if (change.action !== 'status') notify(change.action === 'add'
        ? 'Account added. Sign in, then assign it under By app.' : 'ChatGPT connection updated.');
    } catch (reason) { notify(reason.message,true); }
    finally { busy = false; await refresh(); }
  }

  document.addEventListener('submit',event => {
    const action = event.target.dataset.chatgpt;
    if (!action) return;
    event.preventDefault();
    act({action,...Object.fromEntries(new FormData(event.target))});
  });
  document.addEventListener('change',event => {
    if (event.target.dataset.chatgptDevice === undefined) return;
    selectedDevice = event.target.value;
    status.clear();
    refresh();
  });
  document.addEventListener('click',event => {
    if (event.target.closest('[data-chatgpt-refresh]')) refresh();
    const button = event.target.closest('[data-chatgpt-action]');
    if (!button) return;
    const {chatgptAction:action,id} = button.dataset;
    const account = state.accounts.find(row=>row.id === id);
    if (action === 'remove' && !window.confirm('Remove ' + account.name +
        ' from Atlas and sign out on all paired devices? Apps using this account will lose access.')) return;
    act({action,id,device:selectedDevice});
  });

  return {view,refresh};
}
