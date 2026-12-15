import { address, renderMarkdown } from './markdown.js';

const el = id => document.getElementById(id);
const knowledge = new URLSearchParams(location.search).get('view') === 'knowledge';
const notes = new Map();
el(knowledge ? 'knowledge-link' : 'echo-link').setAttribute('aria-current', 'page');
let files = new Set(), sha = null, version = 0, updating = false;
let treeRequest = null, pollSequence = 0;
const links = new Map();

async function api(route, method = 'GET', body) {
  const options = { method, cache: 'no-store' };
  if (body) { options.headers = { 'Content-Type': 'application/json' }; options.body = JSON.stringify(body); }
  const response = await fetch('/api/' + (knowledge ? '' : 'echo/') + route, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed (' + response.status + ')');
  return data;
}

function route() {
  try { return location.hash.slice(1).split('#').map(decodeURIComponent); }
  catch { return ['Invalid file address']; }
}

function filterNotes() {
  const term = el('find').value.trim().toLowerCase();
  const matches = el('matches');
  matches.hidden = !term;
  el('tree').hidden = !!term;
  matches.replaceChildren();
  if (!term) {
    el('count').textContent = files.size.toLocaleString();
    return;
  }
  const paths = [...files].filter(path => path.toLowerCase().includes(term));
  el('count').textContent = paths.length > 100 ? '100 of ' + paths.length.toLocaleString() : paths.length.toLocaleString();
  if (!paths.length) matches.textContent = 'No matching notes.';
  const [active] = route();
  for (const path of paths.slice(0, 100)) {
    const link = document.createElement('a');
    link.href = address(path);
    if (path === active) link.setAttribute('aria-current', 'page');
    const parts = path.split('/');
    link.textContent = parts.pop();
    if (parts.length) {
      const parent = document.createElement('small');
      parent.textContent = parts.join(' / ');
      link.append(parent);
    }
    matches.append(link);
  }
}
el('find').addEventListener('input', filterNotes);

function tree() {
  const expanded = new Set([...el('tree').querySelectorAll('details[open]')].map(d => d.dataset.path));
  const root = { dirs: new Map(), leaves: [] };
  for (const path of files) {
    const parts = path.split('/');
    const name = parts.pop();
    let folder = root;
    for (const part of parts) {
      if (!folder.dirs.has(part)) folder.dirs.set(part, { dirs: new Map(), leaves: [] });
      folder = folder.dirs.get(part);
    }
    folder.leaves.push({ name, path });
  }
  links.clear();
  function draw(folder, prefix) {
    const fragment = document.createDocumentFragment();
    for (const [name, dir] of [...folder.dirs].sort(([a],[b]) => a.localeCompare(b))) {
      const details = document.createElement('details'), label = document.createElement('summary');
      label.textContent = name;
      details.dataset.path = prefix + name;
      details.open = expanded.has(prefix + name) || (knowledge && !prefix && name === 'Core');
      details.append(label, draw(dir, prefix + name + '/'));
      fragment.append(details);
    }
    for (const { name, path } of folder.leaves.sort((a,b) => a.name.localeCompare(b.name))) {
      const a = document.createElement('a');
      a.textContent = name; a.href = address(path); links.set(path, a); fragment.append(a);
    }
    return fragment;
  }
  el('tree').replaceChildren(draw(root, ''));
}

async function openFile() {
  const ticket = ++version;
  const [path, section] = route();
  const link = links.get(path);
  el('tree').querySelector('[aria-current]')?.removeAttribute('aria-current');
  link?.setAttribute('aria-current', 'page');
  for (let folder = link?.closest('details'); folder; folder = folder.parentElement.closest('details')) folder.open = true;
  el('path').textContent = path || '';
  filterNotes();
  if (knowledge && !path) {
    const heading = document.createElement('h1');
    heading.textContent = 'Recently changed';
    const list = document.createElement('ul');
    for (const note of [...notes.values()].sort((a,b) => b.modified - a.modified).slice(0,20)) {
      const item = document.createElement('li'), a = document.createElement('a');
      a.href = address(note.path);
      a.textContent = note.path.replace(/^Core\//, '').replace(/\.md$/, '');
      item.append(a); list.append(item);
    }
    el('note').replaceChildren(heading, list.childElementCount ? list : 'No Core notes yet.');
    return;
  }
  if (!knowledge && (!files.size || !link)) {
    el('note').textContent = files.size ? 'This file is unavailable in the published Echo.' : 'The published Echo contains no Markdown files.';
    return;
  }
  el('note').textContent = 'Loading file…';
  try {
    const data = await api((knowledge ? 'note' : 'file') + '?path=' + encodeURIComponent(path));
    if (ticket !== version) return;
    el('note').replaceChildren(renderMarkdown(data.text, data.path || path, files, knowledge ? data.links : null));
    document.querySelector('main').scrollTop = 0;
    if (section) document.getElementById('section-' + section)?.scrollIntoView();
  } catch (error) { if (ticket === version) el('note').textContent = error.message; }
}

async function loadTree() {
  const previous = files;
  const data = await api('tree');
  files = new Set(data.files);
  const [path] = route();
  if (!path || (previous.has(path) && !files.has(path))) {
    const next = data.files.find(p => /^readme\.md$/i.test(p)) || data.files.find(p => /^core\/readme\.md$/i.test(p))
      || data.files.find(p => p.startsWith('Knowledge/') || p.startsWith('Core/')) || data.files[0];
    history.replaceState(null, '', next ? address(next) : location.pathname + location.search);
  }
  tree();
  sha = data.sha;
  el('revision').textContent = sha ? 'Echo · ' + sha.slice(0, 8) : '';
  await openFile();
}

function refresh() {
  if (!treeRequest) treeRequest = loadTree().catch(error => {
    if (!sha) { el('tree').textContent = 'Files unavailable'; el('note').textContent = error.message; }
    throw error;
  }).finally(() => { treeRequest = null; });
  return treeRequest;
}

async function poll() {
  const sequence = ++pollSequence;
  try {
    const s = await api('status');
    if (sequence !== pollSequence || updating) return;
    el('update').disabled = s.running;
    el('status').textContent = s.running ? 'Updating Echo…' : s.error ? 'Update failed · ' + s.error :
      s.queued ? 'Echo update queued' : s.lastSuccess ? 'Published ' + new Date(s.lastSuccess).toLocaleString() : 'Awaiting first publication';
    if (s.sha && s.sha !== sha) await refresh();
  } catch (error) {
    if (sequence === pollSequence && !updating) { el('status').textContent = error.message; el('update').disabled = false; }
  }
}

el('update').onclick = async () => {
  updating = true; ++pollSequence;
  el('update').disabled = true;
  el('status').textContent = 'Updating Echo…';
  try {
    const result = await api('update', 'POST');
    if (result.queued) { el('status').textContent = 'Echo update queued'; return; }
    await treeRequest?.catch(() => {});
    await refresh();
    el('status').textContent = result.same ? 'Echo is up to date.' : 'Echo updated.';
  } catch (error) { el('status').textContent = 'Update failed · ' + error.message; }
  finally { updating = false; el('update').disabled = false; }
};

el('settings').onclick = async () => {
  el('dialog').showModal(); el('feedback').textContent = 'Loading settings…';
  el('minutes').value = ''; el('minutes').disabled = el('save').disabled = true;
  try {
    const s = await api('settings');
    el('minutes').value = s.intervalMinutes; el('minutes').disabled = el('save').disabled = false;
    el('feedback').textContent = '';
  } catch (error) { el('feedback').textContent = error.message; }
};
el('close').onclick = () => el('dialog').close();
el('preferences').onsubmit = async event => {
  event.preventDefault();
  el('save').disabled = true;
  try {
    await api('settings', 'PUT', { intervalMinutes: el('minutes').valueAsNumber });
    el('dialog').close();
  } catch (error) { el('feedback').textContent = error.message; }
  finally { el('save').disabled = false; }
};

window.addEventListener('hashchange', openFile);
if (knowledge) {
  el('source').textContent = 'Knowledge';
  document.querySelector('footer').hidden = true;
  el('tree').setAttribute('aria-label', 'Knowledge topics');
  el('note').textContent = 'Loading knowledge…';
  api('list?prefix=Core').then(data => {
    for (const note of data.notes) notes.set(note.path, note);
    files = new Set(notes.keys());
    tree(); openFile();
  }).catch(error => {
    el('tree').textContent = 'Knowledge unavailable';
    el('note').textContent = error.message;
  });
} else {
  refresh().catch(() => {});
  poll();
  setInterval(() => { if (!document.hidden && !updating) poll(); }, 5000);
}
