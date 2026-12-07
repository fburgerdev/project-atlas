// Mnemo's page: search on the left, the note on the right with its backlinks and history.
// The note's address is the hash (#Core/Areas/KStW.md), so the back button works.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const api = (p) => fetch(p).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))));
const LAYERS = ['All', 'Core', 'Threads', 'Archive', 'Work', 'Agent', 'Artifacts'];
let layer = 'All';
let lastQ = '';

function fold(s) { return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss').toLowerCase(); }
function terms(q) { return [...q.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => fold(m[1] ?? m[2])).filter(Boolean); }

// Marks the query's terms in a line of plain text.
function mark(text, ts) {
  const f = fold(text);
  const spans = [];
  for (const t of ts) { let i = -1; while ((i = f.indexOf(t, i + 1)) !== -1) spans.push([i, i + t.length]); }
  spans.sort((a, b) => a[0] - b[0]);
  let out = '', at = 0;
  for (const [a, b] of spans) { if (a < at) continue; out += esc(text.slice(at, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>'; at = b; }
  return out + esc(text.slice(at));
}

// Inline Markdown: code, bold, italics, [[wikilinks]] and [links](url).
function inline(s, links) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_, target, alias) => {
      const t = target.trim();
      const p = links.get(t);
      return p ? `<a href="#${esc(p)}">${alias || t}</a>` : `<a class="missing" title="no such note">${alias || t}</a>`;
    })
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}

// A small Markdown renderer: enough for the vault's notes (headings, lists, tables, quotes, code).
function render(text, links) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let list = 0, code = false, table = null;
  const closeList = () => { while (list > 0) { out.push('</ul>'); list -= 1; } };
  const closeTable = () => { if (table) { out.push('<table>' + table.join('') + '</table>'); table = null; } };
  for (const line of lines) {
    if (/^```/.test(line)) { closeList(); closeTable(); out.push(code ? '</pre>' : '<pre>'); code = !code; continue; }
    if (code) { out.push(esc(line) + '\n'); continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      closeList();
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;
      const cells = line.trim().slice(1, -1).split('|').map((c) => inline(c.trim(), links));
      table = table || [];
      const tag = table.length ? 'td' : 'th';
      table.push('<tr>' + cells.map((c) => `<${tag}>${c}</${tag}>`).join('') + '</tr>');
      continue;
    }
    closeTable();
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { closeList(); const n = Math.min(3, h[1].length + 1); out.push(`<h${n}>${inline(h[2], links)}</h${n}>`); continue; }
    const li = /^(\s*)(?:[-*]|\d+\.)\s+(?:\[[ x]\]\s+)?(.*)$/.exec(line);
    if (li) {
      const depth = Math.floor(li[1].replace(/\t/g, '  ').length / 2) + 1;
      while (list < depth) { out.push('<ul>'); list += 1; }
      while (list > depth) { out.push('</ul>'); list -= 1; }
      out.push(`<li>${inline(li[2], links)}</li>`);
      continue;
    }
    closeList();
    if (/^>\s?/.test(line)) { out.push(`<blockquote>${inline(line.replace(/^>\s?/, ''), links)}</blockquote>`); continue; }
    if (line.trim()) out.push(`<p>${inline(line, links)}</p>`);
  }
  closeList(); closeTable();
  if (code) out.push('</pre>');
  return out.join('');
}

function layerButtons() {
  $('#layers').innerHTML = LAYERS.map((l) => `<button data-l="${l}" class="${l === layer ? 'on' : ''}">${l}</button>`).join('');
  $('#layers').onclick = (e) => { const l = e.target.dataset.l; if (!l) return; layer = l; layerButtons(); search(true); };
}

async function search(force = false) {
  const q = $('#q').value.trim();
  if (!force && q === lastQ) return;
  lastQ = q;
  if (!q) { $('#results').innerHTML = ''; $('#count').textContent = ''; return; }
  const inParam = layer === 'All' ? '' : `&in=${layer}`;
  const r = await api(`/api/search?q=${encodeURIComponent(q)}${inParam}&limit=60`);
  if ($('#q').value.trim() !== q) return;
  const ts = terms(q);
  $('#count').textContent = `${r.results.length}${r.results.length === 60 ? '+' : ''} notes`;
  $('#results').innerHTML = r.results.map((h) => `
    <a class="hit" href="#${esc(h.path)}" data-p="${esc(h.path)}">
      <div class="t">${mark(h.title, ts)}</div>
      <div class="p">${esc(h.path)}</div>
      <div class="s">${mark(h.snippet.text, ts)}</div>
    </a>`).join('') || '<p class="faint" style="padding:14px">Nothing.</p>';
  highlight();
}

function highlight() {
  const p = decodeURIComponent(location.hash.slice(1));
  for (const a of document.querySelectorAll('.hit')) a.classList.toggle('on', a.dataset.p === p);
}

async function open() {
  const p = decodeURIComponent(location.hash.slice(1));
  if (!p) return;
  highlight();
  let n;
  try { n = await api(`/api/note?path=${encodeURIComponent(p)}`); } catch { $('#note').innerHTML = `<p class="faint">No note at ${esc(p)}.</p>`; return; }
  const links = new Map(n.links.filter((l) => l.path).map((l) => [l.target, l.path]));
  const fields = Object.entries(n.fields);
  const body = n.text.replace(/^#\s+.*\n?/m, '');
  $('#note').innerHTML = `
    <h1>${esc(n.title)}</h1>
    <div class="path">${esc(n.path)}</div>
    ${fields.length ? `<div class="fields">${fields.map(([k, v]) => `<b>${esc(k)}</b><span>${inline(v, links)}</span>`).join('')}</div>` : ''}
    ${render(fields.length ? body.split(/\r?\n/).filter((l) => !fields.some(([k]) => l.replace(/^-\s+|\*\*/g, '').startsWith(k + ':'))).join('\n') : body, links)}
    <div class="side"><h3>Linked from</h3><div id="back" class="faint">…</div><h3>History</h3><div id="hist" class="faint">…</div></div>`;
  $('#note').scrollTop = 0;
  api(`/api/backlinks?path=${encodeURIComponent(n.path)}`).then((b) => {
    $('#back').innerHTML = b.backlinks.length ? b.backlinks.map((x) => `<div class="row"><a href="#${esc(x.path)}">${esc(x.title)}</a>${esc(x.text.slice(0, 140))}</div>`).join('') : 'Nothing links here.';
  }).catch(() => { $('#back').textContent = ''; });
  api(`/api/history?path=${encodeURIComponent(n.path)}`).then((h) => {
    $('#hist').innerHTML = h.commits.length ? h.commits.map((c) => `<div class="row ver" data-sha="${c.sha}"><a>${c.date.slice(0, 10).split('-').reverse().join('-')}</a>${esc(c.subject)}</div>`).join('') : 'No history (no git here).';
    $('#hist').onclick = async (e) => {
      const row = e.target.closest('.ver');
      if (!row) return;
      const v = await api(`/api/version?path=${encodeURIComponent(n.path)}&sha=${row.dataset.sha}`).catch(() => null);
      if (!v) { row.insertAdjacentHTML('beforeend', ' <span class="faint">(not at this path then)</span>'); return; }
      const box = document.createElement('div');
      box.className = 'fields';
      box.style.display = 'block';
      box.innerHTML = render(v.text, links);
      row.after(box);
    };
  }).catch(() => { $('#hist').textContent = ''; });
}

let timer;
$('#q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 150); });
document.addEventListener('keydown', (e) => { if (e.key === '/' && document.activeElement !== $('#q')) { e.preventDefault(); $('#q').focus(); $('#q').select(); } });
window.addEventListener('hashchange', open);
layerButtons();
open();
