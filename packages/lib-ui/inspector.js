import './view-switch.js';

const el = (tag, text) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
};
async function get(path, signal) {
  const response = await fetch('/api/inspector/' + path, {signal,cache:'no-store'});
  if (!response.ok) throw new Error(response.status === 403 ? 'Available on the local device only.' : 'Source unavailable.');
  return response.json();
}
function button(label, click) {
  const b = el('button', label);
  b.type = 'button';
  b.onclick = click;
  return b;
}
let renderer;
function loadMermaid() {
  if (!renderer) renderer = new Promise((resolve,reject) => {
    const script = el('script');
    script.src = '/packages/lib-ui/vendor/mermaid.min.js';
    script.onload = () => {
      window.mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'dark',flowchart:{htmlLabels:false}});
      resolve(window.mermaid);
    };
    script.onerror = () => reject(new Error('Map renderer unavailable.'));
    document.head.append(script);
  });
  return renderer;
}
let sequence = 0;
export async function mountInspector(root) {
  root.classList.add('relationship-inspector');
  root.textContent = 'Loading relationships…';
  let catalog;
  try { catalog = await get('catalog'); }
  catch (error) { root.textContent = error.message; return; }
  const names = new Map(catalog.nodes.map(n => [n.id,n.title]));
  const map = el('div'), peers = el('nav'), panel = el('section');
  peers.setAttribute('aria-label','Map locations');
  panel.setAttribute('aria-live','polite');
  root.replaceChildren(map,peers,panel);
  let current, activePeer, failuresOnly = false, directionFilter = 'both';
  async function select(id, direction, exact) {
    activePeer = id;
    current?.abort();
    current = new AbortController();
    const signal = current.signal;
    peers.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed',String(b.dataset.id === id)));
    const home = id === catalog.app;
    panel.replaceChildren(el('h2', home ? names.get(id) + ' data' : names.get(id)));
    if (direction) {
      panel.firstChild.tabIndex = -1;
      panel.firstChild.focus();
    }
    if (home) {
      async function branch(container,parent) {
        container.textContent = 'Loading…';
        try {
          const {nodes} = await get('data' + (parent == null ? '' : '?parent=' + encodeURIComponent(parent)),signal);
          container.replaceChildren();
          if (!nodes.length) container.textContent = 'No records.';
          for (const n of nodes) {
            if (n.hasChildren) {
              const detail = el('details'), body = el('div');
              detail.append(el('summary',n.title),body);
              detail.ontoggle = () => { if (detail.open && !body.childNodes.length) branch(body,n.id); };
              container.append(detail);
            } else container.append(el('p',n.title));
          }
        } catch (e) { if (!signal.aborted) container.textContent = e.message; }
      }
      const tree = el('div');
      panel.append(tree);
      await branch(tree,null);
      return;
    }
    const ops = catalog.operations.filter(o => (o.from === id || o.to === id) &&
      (!direction || (o.from === direction.from && o.to === direction.to)) &&
      (!exact || o.id === exact) &&
      (directionFilter === 'both' || (o.to === catalog.app ? 'incoming' : 'outgoing') === directionFilter));
    const filter = el('select');
    filter.setAttribute('aria-label','Operation direction');
    for (const [value,title] of [['both','Both directions'],['incoming','Incoming'],['outgoing','Outgoing']]) {
      const option = el('option',title);
      option.value = value;
      filter.append(option);
    }
    filter.value = directionFilter;
    filter.onchange = () => { directionFilter = filter.value; select(activePeer); };
    const toggle = el('input'), label = el('label',' Failures only');
    toggle.type = 'checkbox';
    toggle.checked = failuresOnly;
    toggle.onchange = () => { failuresOnly = toggle.checked; select(id,direction,exact); };
    label.prepend(toggle);
    panel.append(filter,label);
    if (!ops.length) panel.append(el('p','No operations in this direction.'));
    if (ops.length > 1) {
      const menu = el('nav');
      menu.setAttribute('aria-label','Individual operations');
      for (const op of ops) menu.append(button(op.method + ' ' + op.route + ' → ' + op.title,() => select(id,op,op.id)));
      panel.append(menu);
      if (direction) return;
    }
    for (const op of ops) {
      const section = el('article');
      section.append(el('h3',op.title),el('p',names.get(op.from) + ' → ' + names.get(op.to)),
        el('code',op.method + ' ' + op.route),el('p',op.description));
      const log = el('div');
      section.append(el('p','Access · ' + op.access),el('p','Inputs · ' + op.inputs));
      if (op.sequence && ops.length === 1) {
        const flow = el('div');
        section.append(flow);
        const lines = ['sequenceDiagram'];
        for (const participant of new Set(op.sequence.flatMap(([a,b]) => [a,b])))
          lines.push('participant ' + participant + ' as ' + (names.get(participant) || participant));
        for (const [a,b,action] of op.sequence) lines.push(a + '->>' + b + ': ' + action);
        loadMermaid().then(m => m.render('operation-flow-' + (++sequence),lines.join('\n')))
          .then(({svg}) => { flow.innerHTML = svg; }).catch(() => { flow.textContent = op.sequence.map(s => s[2]).join(' → '); });
      }
      section.append(el('h4','Recorded examples'));
      async function refresh() {
        log.textContent = 'Loading…';
        try {
          const response = await get('exchanges?operation=' + encodeURIComponent(op.id),signal);
          const rows = response.rows.filter(row => !failuresOnly || row.status >= 400);
          log.replaceChildren();
          if (!rows.length) log.textContent = failuresOnly ? 'No recorded failures.' : 'No recorded exchanges.';
          for (const row of rows) {
            const detail = el('details');
            detail.append(el('summary', new Date(row.at).toLocaleString() + ' · ' + row.status + ' · ' + row.durationMs + ' ms'));
            for (const side of ['request','response']) {
              const fields = Object.entries(row[side] || {}).map(([key,v]) => {
                if (key === '$body') return v === 'binary' ? '[binary body omitted]' : '[text body redacted]';
                if (key === '$truncated') return '[truncated]';
                if (typeof v === 'object' && Object.hasOwn(v,'value')) return key + ': ' + JSON.stringify(v.value);
                return key + ': ' + (typeof v === 'string' ? '[' + v + ' omitted]' : v.items + ' items');
              });
              detail.append(el('strong',side),el('pre',fields.join('\n') || 'No captured fields'));
            }
            log.append(detail);
          }
        } catch (e) { if (!signal.aborted) log.textContent = e.message; }
      }
      section.append(button('Refresh exchanges',refresh),log);
      panel.append(section);
      void refresh();
    }
  }
  for (const node of catalog.nodes) {
    const b = button(node.title,() => select(node.id));
    b.dataset.id = node.id;
    peers.append(b);
  }
  void select(catalog.app);
  try {
    const mermaid = await loadMermaid();
    const lines = ['flowchart LR'];
    // Labels are catalog text. IDs in Mermaid are generated locally.
    const labels = t => Array.from(t,c => /[a-zA-Z0-9 -]/.test(c) ? c : '#' + c.codePointAt(0) + ';').join('');
    const ids = new Map(catalog.nodes.map((n,i) => [n.id,'n' + i]));
    catalog.nodes.forEach(n => lines.push(ids.get(n.id) + '["' + labels(n.title) + '"]'));
    const edges = new Map(catalog.operations.map(o => [o.from + ':' + o.to,o]));
    const directions = [...edges.values()];
    directions.forEach((op,i) => {
      const group = catalog.operations.filter(o => o.from === op.from && o.to === op.to);
      const label = [...new Set(group.map(o => o.title.split(' ')[0]))].slice(0,2).join(' / ') +
        (group.length > 1 ? ' (' + group.length + ')' : '');
      lines.push(ids.get(op.from) + ' edge' + i + '@-->|"' + labels(label) + '"| ' + ids.get(op.to));
    });
    const {svg} = await mermaid.render('relationship-map-' + (++sequence),lines.join('\n'));
    map.innerHTML = svg;
    directions.forEach((op,i) => {
      const edge = map.querySelector('path[data-id="edge' + i + '"]');
      if (edge) {
        edge.style.cursor = 'pointer';
        edge.setAttribute('tabindex','0');
        edge.setAttribute('role','button');
        edge.setAttribute('aria-label',names.get(op.from) + ' to ' + names.get(op.to));
        const activate = () => { directionFilter = 'both'; select(op.from === catalog.app ? op.to : op.from,op); };
        edge.addEventListener('click',activate);
        edge.addEventListener('keydown',event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            activate();
          }
        });
      }
    });
    for (const n of catalog.nodes) {
      const shape = [...map.querySelectorAll('g.node')].find(item => item.textContent.trim() === n.title);
      if (shape) {
        shape.style.cursor = 'pointer';
        shape.addEventListener('click',() => select(n.id));
      }
    }
  } catch { map.textContent = 'Use the locations below to explore this map.'; }
}
