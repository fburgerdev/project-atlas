const el = id => document.getElementById(id);
let state, dir = '', renameId, snapshot;
const node = (tag, text, cls) => Object.assign(document.createElement(tag), {textContent:text, className:cls || ''});
function button(label, fn) {
  const b = node('button', label);
  b.onclick = () => Promise.resolve().then(fn).catch(report);
  return b;
}
function report(error) { el('status').textContent = error.message; if (!state) el('count').textContent = 'Collection unavailable'; }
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
function go(path) { dir = path; el('find').value = ''; render(); }
el('find').oninput = () => { if (state) render(); };
function size(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}
function row(file, deleted) {
  const wrap = node('div', '', 'row');
  const url = '/files/' + encodeURIComponent(file.id);
  const action = '/api' + url + '/';
  const latest = file.versions.find(v => v.revision === file.revision);
  const info = ['Revision ' + file.revision];
  if (latest) info.push(size(latest.size), new Date(latest.at).toLocaleDateString());
  wrap.append(node('div', deleted ? file.path : file.path.slice(dir.length), 'name'), node('small', info.join(' · ')));
  const actions = node('div', '', 'actions');
  if (deleted) actions.append(button('Restore', () => post(action + 'restore')));
  else {
    actions.append(download('Download current', url), button('Rename', () => {
      renameId = file.id;
      el('newPath').value = file.path;
      el('rename').showModal();
    }), button('Delete', () => post(action + 'trash')));
  }
  if (!deleted) actions.lastElementChild.className = 'remove';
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
  const term = el('find').value.trim().toLowerCase();
  const visible = live.filter(f => f.path.startsWith(dir) && f.path.slice(dir.length).toLowerCase().includes(term));
  el('count').textContent = visible.length.toLocaleString() + (visible.length === 1 ? ' file' : ' files') +
    (term ? ' found' : ' including subfolders');
  const folders = new Map();
  if (!term) for (const file of visible) {
    const path = file.path.slice(dir.length);
    if (!path.includes('/')) continue;
    const name = path.split('/')[0];
    folders.set(name, (folders.get(name) || 0) + 1);
  }
  const rows = el('rows');
  rows.replaceChildren();
  for (const name of [...folders.keys()].sort()) {
    const group = node('div', '', 'row folder');
    const count = folders.get(name);
    group.append(button(name, () => go(dir + name + '/')), node('small', count + (count === 1 ? ' file' : ' files')));
    rows.append(group);
  }
  for (const f of visible.filter(f => term || !f.path.slice(dir.length).includes('/')).sort((a,b) => a.path.localeCompare(b.path))) rows.append(row(f, false));
  if (!visible.length && available) rows.append(node('p', term ? 'No matching files in this folder.' : 'This folder is empty.'));
  const deleted = files.filter(f => f.deleted && !f.purged);
  el('deleted').replaceChildren(...deleted.map(f => row(f, true)));
  el('bin-count').textContent = deleted.length.toLocaleString();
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

async function copies(input) {
  const destinations=await request('/api/destinations',input?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}:undefined);
  el('copyList').replaceChildren(...destinations.map(d=>{
    const row=node('div','','row');
    row.append(node('span',d.folder+' · '+d.mode+(d.prefix?' · '+d.prefix:'')+(d.available?' · connected':' · check storage')),
      button('Disconnect',()=>copies({remove:d.id})));
    return row;
  }));
}
el('copies').ontoggle=()=>{if(el('copies').open) copies().catch(report);};
el('copyMode').onchange=()=>{el('copyPrefix').disabled=el('copyMode').value==='archive';};
el('copyForm').onsubmit=async e=>{
  e.preventDefault();
  try {
    await copies({folder:el('copyRoot').value,mode:el('copyMode').value,prefix:el('copyPrefix').disabled?'':el('copyPrefix').value});
    el('copyRoot').value='';
  } catch(error) {report(error);}
};
