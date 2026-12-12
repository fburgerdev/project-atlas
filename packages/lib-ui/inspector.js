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
let diagramNumber = 0;
async function drawSequence(steps, names, fallback) {
  // Free-form labels always have a literal DOM rendering. Only simple labels enter Mermaid's grammar.
  const participants = [...new Set(steps.flatMap(([from,to]) => [from,to]))];
  const labels = [...participants.map(id => names.get(id) || id), ...steps.map(step => step[2])];
  if (!labels.every(label => /^[a-zA-Z0-9][a-zA-Z0-9 ,.'()-]*$/.test(label))) return;
  if (!renderer) renderer = new Promise((resolve,reject) => {
    const script = el('script');
    script.src = '/packages/lib-ui/vendor/mermaid.min.js';
    script.onload = () => {
      window.mermaid.initialize({startOnLoad:false, securityLevel:'strict', theme:'dark'});
      resolve(window.mermaid);
    };
    script.onerror = reject;
    document.head.append(script);
  });
  const ids = new Map(participants.map((id,i) => [id,'participant' + i]));
  const lines = ['sequenceDiagram'];
  for (const id of participants) lines.push('participant ' + ids.get(id) + ' as ' + (names.get(id) || id));
  for (const [from,to,action] of steps) lines.push(ids.get(from) + '->>' + ids.get(to) + ': ' + action);
  try {
    const mermaid = await renderer;
    const {svg} = await mermaid.render('operation-flow-' + (++diagramNumber),lines.join('\n'));
    const visual = el('div');
    visual.className = 'sequence-visual';
    visual.setAttribute('aria-hidden','true');
    visual.innerHTML = svg;
    fallback.before(visual);
    fallback.classList.add('sequence-transcript');
  } catch {
    // The ordered steps remain available when the optional renderer cannot draw the sequence.
  }
}

function operationLink(op, traffic = false) {
  const link = el('a', traffic ? 'Recorded traffic' : op.method + ' ' + op.route + ' → ' + op.title);
  if (traffic) link.setAttribute('aria-label','Recorded traffic for ' + op.title);
  link.href = '#' + new URLSearchParams({[traffic ? 'traffic' : 'operation']:op.id});
  return link;
}

function renderMap(map, catalog, names, select, openEdge) {
  map.className = 'relationship-map';
  map.setAttribute('aria-label','Relationship map');
  for (const peer of catalog.nodes.filter(n => n.id !== catalog.app)) {
    const row = el('div'), lanes = el('div');
    row.className = 'map-row';
    lanes.className = 'map-lanes';
    row.append(button(names.get(catalog.app),() => select(catalog.app)),lanes,button(peer.title,() => select(peer.id)));
    for (const [from,to] of [[catalog.app,peer.id],[peer.id,catalog.app]]) {
      const ops = catalog.operations.filter(op => op.from === from && op.to === to);
      if (!ops.length) continue;
      const incoming = to === catalog.app;
      const edge = button('',() => openEdge(peer.id,ops[0]));
      edge.className = incoming ? 'map-edge incoming' : 'map-edge outgoing';
      edge.setAttribute('aria-label',names.get(from) + ' to ' + names.get(to) + ' · ' + ops[0].title);
      const action = el('span',ops[0].title);
      action.className = 'edge-action';
      edge.append(action);
      edge.title = ops[0].description;
      edge.setAttribute('aria-description',ops.length + (ops.length === 1 ? ' operation. ' : ' operations. ') + ops[0].description);
      if (ops.length > 1) edge.append(el('small','+' + (ops.length - 1)));
      lanes.append(edge);
    }
    map.append(row);
  }
}
export async function mountInspector(root) {
  root.classList.add('relationship-inspector');
  root.textContent = 'Loading relationships…';
  let catalog;
  try { catalog = await get('catalog'); }
  catch (error) { root.textContent = error.message; return; }
  const names = new Map(catalog.nodes.map(n => [n.id,n.title]));
  const map = el('section'), peers = el('nav'), panel = el('section');
  peers.setAttribute('aria-label','Map locations');
  panel.setAttribute('aria-live','polite');
  root.replaceChildren(map,peers,panel);
  let current, activePeer, failuresOnly = false, directionFilter = 'both';
  async function select(id, direction, exact, traffic = false) {
    if (!exact && /^#(?:operation|traffic)=/.test(location.hash)) window.history.replaceState(null,'',location.pathname + location.search);
    activePeer = id;
    current?.abort();
    current = new AbortController();
    const signal = current.signal;
    peers.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed',String(b.dataset.id === id)));
    const home = id === catalog.app;
    panel.replaceChildren(el('h2', direction ? names.get(direction.from) + ' → ' + names.get(direction.to) : home ? names.get(id) + ' data' : names.get(id)));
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
      for (const op of ops) {
        const item = el('div');
        item.append(operationLink(op),operationLink(op,true),el('p',op.description));
        menu.append(item);
      }
      panel.append(menu);
      if (direction) return;
    }
    for (const op of ops) {
      const section = el('article');
      const route = operationLink(op);
      route.replaceChildren(el('code',op.method + ' ' + op.route));
      section.append(el('h3',op.title),el('p',names.get(op.from) + ' → ' + names.get(op.to)),
        route,el('p',op.description));
      const log = el('div');
      section.append(el('p','Access · ' + op.access),el('p','Inputs · ' + op.inputs));
      if (op.sequence && ops.length === 1) {
        const flow = el('ol');
        flow.className = 'operation-sequence';
        flow.setAttribute('aria-label','Operation sequence');
        for (const [from,to,action] of op.sequence) {
          const step = el('li');
          step.append(el('strong',(names.get(from) || from) + ' → ' + (names.get(to) || to)),el('div',action));
          flow.append(step);
        }
        section.append(flow);
        void drawSequence(op.sequence,names,flow);
      }
      const history = el('h4','Recorded examples');
      history.tabIndex = -1;
      section.append(operationLink(op,true),history);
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
      if (traffic) history.focus();
      void refresh();
    }
  }
  for (const node of catalog.nodes) {
    const b = button(node.title,() => select(node.id));
    b.dataset.id = node.id;
    peers.append(b);
  }
  function openEdge(peer,op) {
    directionFilter = 'both';
    select(peer,op);
  }
  function followLink() {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const op = catalog.operations.find(o => o.id === (fragment.get('traffic') ?? fragment.get('operation')));
    if (!op) return false;
    directionFilter = 'both';
    select(op.from === catalog.app ? op.to : op.from,op,op.id,fragment.has('traffic'));
    return true;
  }
  panel.addEventListener('click',event => {
    const link = event.target.closest('a');
    if (link && link.hash === location.hash) followLink();
  });
  window.addEventListener('hashchange',() => { if (!followLink()) select(catalog.app); });
  renderMap(map,catalog,names,select,openEdge);
  if (!followLink()) void select(catalog.app);
}
