const el = id => document.getElementById(id);
let state, dir = '', renameId, snapshot;
const node = (tag, text, cls) => Object.assign(document.createElement(tag), {textContent:text, className:cls || ''});
function button(label, fn) {
  const b = node('button', label);
  b.onclick = () => Promise.resolve().then(fn).catch(report);
  return b;
}
function report(error) { el('status').textContent = error.message; }
async function request(url, options) {
  const r = await fetch(url, options);
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || 'Request failed.');
  return data;
}
async function refresh(force = false) {
  const data = await request('/api/files');
  const next = JSON.stringify(data);
  if (!force && snapshot === next) return;
  snapshot = next;
  state = data;
  render();
}
async function post(url, data = {}) {
  await request(url, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)});
  await refresh(true);
}
function download(label, url) {
  const link = node('a', label);
  link.href = url;
  return link;
}
function go(path) { dir = path; render(); }
function row(file, deleted) {
  const wrap = node('div', '', 'row');
  const url = '/files/' + encodeURIComponent(file.id);
  const action = '/api' + url + '/';
  wrap.append(node('div', deleted ? file.path : file.path.slice(dir.length), 'name'), node('small', 'Revision ' + file.revision));
  const actions = node('div', '', 'actions');
  if (deleted) actions.append(button('Restore', () => post(action + 'restore')));
  else {
    actions.append(download('Download current', url), button('Rename', () => {
      renameId = file.id;
      el('newPath').value = file.path;
      el('rename').showModal();
    }), button('Delete', () => post(action + 'trash')));
  }
  wrap.append(actions);
  const history = node('details', '');
  history.append(node('summary', 'Versions (' + file.versions.length + ')'));
  for (const v of [...file.versions].reverse()) {
    const item = node('div', '', 'version');
    item.append(download('Revision ' + v.revision, url + '/versions/' + v.revision),
      node('small', new Date(v.at).toLocaleString() + ' · ' + v.size + ' bytes'),
      button('Restore revision ' + v.revision, () => post(action + 'restore', {revision:v.revision})));
    history.append(item);
  }
  wrap.append(history);
  return wrap;
}
function render() {
  const {folder, available, files} = state;
  el('location').textContent = folder || '';
  el('status').textContent = !folder ? 'Choose a storage folder to begin.' : !available ? 'Storage disk missing or unavailable.' : '';
  if (!folder) el('settings').open = true;
  el('upload').disabled = !available;
  const live = files.filter(f => !f.deleted);
  while (dir && !live.some(f => f.path.startsWith(dir))) dir = dir.replace(/[^/]+\/$/, '');
  const crumbs = el('crumbs');
  crumbs.replaceChildren(button('All files', () => go('')));
  let prefix = '';
  for (const part of dir.split('/').filter(Boolean)) {
    const next = prefix + part + '/';
    crumbs.append(node('span', '/'), button(part, () => go(next)));
    prefix = next;
  }
  const visible = live.filter(f => f.path.startsWith(dir));
  const folders = new Set(visible.map(f => f.path.slice(dir.length)).filter(p => p.includes('/')).map(p => p.split('/')[0]));
  const rows = el('rows');
  rows.replaceChildren();
  for (const name of [...folders].sort()) {
    const group = node('div', '', 'row');
    group.append(button(name + '/', () => go(dir + name + '/')));
    rows.append(group);
  }
  for (const f of visible.filter(f => !f.path.slice(dir.length).includes('/')).sort((a,b) => a.path.localeCompare(b.path))) rows.append(row(f, false));
  if (!visible.length && available) rows.append(node('p', 'This folder is empty.'));
  const deleted = files.filter(f => f.deleted);
  el('deleted').replaceChildren(...deleted.map(f => row(f, true)));
  el('bin').hidden = !deleted.length;
}
el('refresh').onclick = () => post('/api/scan').catch(report);
el('folderForm').onsubmit = async e => {
  e.preventDefault();
  try { await post('/api/folder', {folder:el('folder').value}); el('settings').open = false; } catch (error) { report(error); }
};
el('upload').onclick = () => el('picker').click();
el('picker').onchange = async e => {
  const target = dir;
  try {
    for (const file of e.target.files) await request('/api/files?path=' + encodeURIComponent(target + file.name),
      {method:'POST', headers:{'Content-Type':'application/octet-stream'}, body:file});
    await refresh(true);
  } catch (error) { await refresh(); report(error); }
  finally { e.target.value = ''; }
};
el('cancel').onclick = () => el('rename').close();
el('renameForm').onsubmit = async e => {
  e.preventDefault();
  el('rename').close();
  try { await post('/api/files/' + encodeURIComponent(renameId) + '/rename', {path:el('newPath').value}); } catch (error) { report(error); }
};
refresh().catch(report);
setInterval(() => { if (!document.hidden) refresh().catch(report); }, 10000);
