import {mountInspector} from '/packages/lib-ui/inspector.js';
if (location.hash) location.replace('/index.html'+location.hash);
else mountInspector(document.querySelector('#inspector'));

const results = document.querySelector('#results');
let search;
async function show(container,parent,signal) {
  container.textContent = 'Loading…';
  try {
    const response = await fetch('/api/inspector/data?' + new URLSearchParams({parent}), {signal});
    if (!response.ok) throw Error(response.status === 403 ? 'Available on the local device only.' : 'Vault unavailable.');
    const {nodes} = await response.json();
    container.replaceChildren();
    if (!nodes.length) container.textContent = 'No matches.';
    for (const node of nodes) {
      if (!node.hasChildren) {
        const text = document.createElement('pre');
        text.textContent = node.title;
        container.append(text);
        continue;
      }
      const detail = document.createElement('details'), title = document.createElement('summary'), body = document.createElement('div');
      title.textContent = node.title;
      detail.append(title,body);
      detail.ontoggle = () => { if (detail.open && !body.childNodes.length) show(body,node.id,signal); };
      container.append(detail);
    }
  } catch (error) { if (!signal.aborted) container.textContent = error.message; }
}
document.querySelector('form').onsubmit = event => {
  event.preventDefault();
  search?.abort();
  search = new AbortController();
  show(results,'search:'+new FormData(event.currentTarget).get('query'),search.signal);
};
