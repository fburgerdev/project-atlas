'use strict';
const byId = id => document.getElementById(id);
let groups = new Map(), people = [], selected = '';

function element(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

function groupButton(id, title, count) {
  const button = element('button',title);
  if (count != null) {
    button.append(element('span',count));
    button.setAttribute('aria-pressed',String(selected===id));
  }
  button.onclick = () => {
    selected = id;
    byId('search').value = '';
    render();
    byId('groups').querySelector('[aria-pressed=true]').focus({preventScroll:true});
  };
  return button;
}

function render() {
  const query = byId('search').value.trim().toLocaleLowerCase();
  const rows = people.filter(p => (!selected || p.groups.includes(selected)) && p.title.toLocaleLowerCase().includes(query));
  byId('title').textContent = groups.get(selected)?.title || 'All people';
  byId('count').textContent = rows.length + (rows.length === 1 ? ' person' : ' people');
  byId('groups').replaceChildren(groupButton('', 'All people', people.length),
    ...Array.from(groups, ([id,g])=>groupButton(id,g.title,g.count)));
  const list = byId('people');
  list.replaceChildren();
  for (const p of rows) {
    const row = document.createElement('li');
    const badge = element('span', p.title.trim().split(/\s+/).slice(0,2).map(word=>Array.from(word)[0]).join('').toLocaleUpperCase());
    badge.setAttribute('aria-hidden','true');
    const links = document.createElement('div');
    for (const id of p.groups) links.append(groupButton(id,groups.get(id).title));
    if (!p.groups.length) links.textContent = 'No group';
    row.append(badge,element('strong',p.title),links);
    list.append(row);
  }
  if (!rows.length) list.append(element('li',query ? 'No names match this search.' : 'No people indexed here yet.'));
}

async function load() {
  const status = byId('status');
  byId('refresh').disabled = true;
  status.textContent = 'Reading the people index…';
  try {
    const response = await fetch('/api/directory',{mode:'same-origin',cache:'no-store'});
    if (!response.ok) throw Error(response.status);
    const {nodes} = await response.json();
    // Keep only display names and group relationships in the directory.
    groups = new Map(nodes.filter(n=>n.type==='group').map(n=>[n.id,{title:n.title,count:0}]));
    people = nodes.filter(n=>n.type==='person').map(n=>{
      const ids = [...new Set([n.parentId,...(n.parentIds||[])])].filter(id=>groups.has(id));
      for (const id of ids) groups.get(id).count++;
      return {title:n.title,groups:ids};
    }).sort((a,b)=>a.title.localeCompare(b.title));
    if (!groups.has(selected)) selected = '';
    render();
    byId('directory').hidden = false;
    status.textContent = '';
  } catch (error) {
    byId('directory').hidden = true;
    byId('groups').replaceChildren();
    byId('people').replaceChildren();
    people = []; groups.clear();
    status.textContent = error.message === '403' ? 'Open Agora on its host to read the directory.' :
      'Could not load the people index. Check the Mnemo connection and refresh.';
  } finally { byId('refresh').disabled = false; }
}
byId('search').oninput = render;
byId('refresh').onclick = load;
load();
