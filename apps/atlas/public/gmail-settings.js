// The broker exposes one personal Google handover on the current device.
const apps = {
  hermes: { name: 'Hermes', action: 'inbox-sync', title: 'Hermes inbox sync', port: 4950 },
  hestia: { name: 'Hestia', action: 'read', title: 'Hestia mail reads', port: 4317 },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function gmailRoute(hash) {
  const [path, query] = hash.slice(1).split('?');
  if (path !== 'connections/gmail' && path !== 'apps/hestia/access') return null;
  const from = new URLSearchParams(query).get('app');
  return { appView: path === 'apps/hestia/access', from: Object.hasOwn(apps, from) ? from : null };
}

export function gmailSettings(redraw, request = fetch) {
  let account = null, loading = true, saving = false, message = '', error = '', version = 0;

  function receive(data) {
    if (!Array.isArray(data?.accounts) || data.accounts.length > 1) throw Error();
    const a = data.accounts[0];
    if (a && (!a.account || !Object.entries(apps).every(([app, { action }]) =>
      a.grants?.some(g => g.app === app && g.action === action && typeof g.allowed === 'boolean')))) throw Error();
    account = a;
  }

  async function refresh(note = '') {
    if (saving) return;
    const v = ++version;
    loading = true;
    error = '';
    message = note;
    redraw();
    try {
      const r = await request('/api/gmail-access', { cache: 'no-store' });
      if (!r.ok) throw Error(String(r.status));
      const data = await r.json();
      if (v === version) receive(data);
    } catch (e) {
      if (v === version) {
        account = null;
        error = e.message === '403' ? 'Open Atlas on this device using its localhost or 127.0.0.1 address.'
          : 'Atlas could not load Gmail access. Check the local Atlas service and refresh.';
      }
    } finally {
      if (v === version) { loading = false; redraw(); }
    }
  }

  async function toggle(id, app) {
    if (loading || saving || !account || account.account !== id || !Object.hasOwn(apps, app)) return;
    const { action, title } = apps[app];
    const allowed = !account.grants.find(g => g.app === app && g.action === action).allowed;
    saving = true;
    message = 'Saving access…';
    redraw();
    try {
      const r = await request('/api/gmail-access/grant', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: id, app, action, allowed }) });
      if (!r.ok) throw Error(String(r.status));
      receive(await r.json());
      message = account?.account === id ? title + (allowed ? ' enabled.' : ' revoked.') : 'The account changed. Review access for the current account.';
    } catch (e) {
      saving = false;
      return refresh(e.message === '409' ? 'The account changed. Review access for the current account.'
        : 'Atlas could not confirm the change. Check the current access below before trying again.');
    }
    saving = false;
    redraw();
  }

  function view(route, reg, live) {
    const { from, appView } = route;
    const query = from ? '?app=' + from : '';
    const self = live.devices.find(d => d.self)?.id;
    const back = reg?.apps.find(a => a.id === from || (from && a.path === 'apps/' + from) || (from === 'hestia' && a.id === 'dot'))
      ?.installs?.find(i => i.device === self && /^https?:\/\//i.test(i.url))?.url;
    const link = from ? `<a id="gmail-back" href="${esc(back || 'http://127.0.0.1:' + (live?.ports?.[from] || apps[from].port) + '/')}">Back to ${apps[from].name}</a>` : '';
    const conn = reg?.connections.find(c => c.id === 'google');
    let body;
    if (loading) body = '<p role="status">Loading personal Gmail…</p>';
    else if (error) body = `<p id="gmail-help" tabindex="-1" role="alert">${esc(error)}</p>`;
    else if (!account) {
      let step;
      if (!reg) step = 'Refresh Atlas to load the Google connection.';
      else if (!conn) step = 'In <a href="#connections">Connections</a>, add a connection named Google and choose Mail and calendar.';
      else if (!live.secrets?.available) step = 'Enable Atlas credential storage, then refresh. ' + esc(live.secrets?.reason);
      else if (conn.secret && !self) step = 'Atlas has a stored Google sign-in. Connect this device to Tailscale, then refresh to hand it over.';
      else if (conn.secret) step = 'Atlas has a stored Google sign-in. <button id="gmail-setup" class="ui-small" data-gmail-device>Hand over to this device</button>';
      else step = 'Use your existing Dot or Hestia Google sign-in, or sign in with Google. <button id="gmail-setup" class="ui-small" data-cred="google">Connect Google</button>';
      body = `<section class="ui-card card"><h2 id="gmail-help" tabindex="-1">Connect personal Gmail on this device</h2><p>${step}</p></section>`;
    } else {
      const on = app => account.grants.find(g => g.app === app && g.action === apps[app].action).allowed;
      const grant = app => {
        const a = apps[app];
        const blocked = app === 'hestia' && on(app) && !on('hermes');
        const text = app === 'hermes' ? 'Syncs inbox messages and handles code mail, including marking it read and moving it to trash.'
          : 'Reads messages, threads and attachments through Hermes. Reads require both grants.';
        return `<section class="ui-card card${app === from ? ' gmail-target' : ''}"><div class="card-head"><h2 tabindex="-1" id="gmail-${app}" class="grow">${a.title}</h2>
          <span class="ui-chip ${on(app) && !blocked ? 'ui-sea' : 'ui-off'}">${blocked ? 'Enabled · blocked by Hermes' : on(app) ? 'Enabled' : 'Off'}</span></div>
          <p>${text}</p><div><button id="gmail-change-${app}" aria-label="${on(app) ? 'Revoke' : 'Enable'} ${a.title}" class="ui-small" aria-disabled="${saving}" data-gmail-app="${app}" data-account="${esc(account.account)}">${on(app) ? 'Revoke' : 'Enable'}</button></div></section>`;
      };
      body = `<p class="gmail-account"><strong>${esc(account.email || 'Personal Google account')}</strong> · on this device</p>
        ${appView ? grant('hestia') + `<p>Hermes inbox sync is ${on('hermes') ? 'enabled' : 'off'}.</p>` : grant('hermes') + grant('hestia')}`;
    }
    return `<div class="gmail-settings"><header class="view"><div>
      <a id="gmail-parent" href="${appView ? '#apps' : '#connections'}">${appView ? 'Apps' : 'Connections'}</a>
      <h1>${appView ? 'Hestia access' : 'Personal Gmail'}</h1>
      <p class="sub">${appView ? 'Hestia uses Hermes to read personal Gmail on this device.' : 'Manage which apps can sync or read your personal Gmail on this device.'}</p></div></header>
      <div class="row"><button id="gmail-refresh" class="ui-quiet ui-small" data-gmail-refresh ${saving ? 'disabled' : ''}>Refresh access</button>${link}
      ${appView ? `<a id="gmail-account-link" href="#connections/gmail${query}">Manage account access</a>` : `<a id="gmail-hestia-link" href="#apps/hestia/access${query}">Hestia access</a>`}</div>
      <div role="status">${esc(message)}</div>${body}
      <p class="card-about">Sending, saving drafts, archiving mail and calendar actions you start in an app use its existing Google authorization. These grants control inbox sync and mail reads.</p></div>`;
  }
  return { refresh, toggle, view };
}
