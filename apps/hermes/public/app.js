const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let state = null;
let tab = location.hash === '#read' ? 'log' : 'open';
let showGrey = false;
const openText = new Set();
const textCache = new Map();

const api = async (url, body) => {
  const headers = { 'X-Hermes-UI': '1' };
  const r = await fetch(url, body === undefined ? { headers } : { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
};
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2500); }

function when(ms) {
  const d = new Date(ms), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
}
const ago = (ms) => { if (!ms) return 'never'; const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function channelOf(item) {
  if (item.source === 'whatsapp') return 'whatsapp';
  return item.provider === 'outlook' ? 'outlook' : 'gmail';
}

function filterMessages() {
  const term = $('#find').value.trim().toLowerCase();
  const channel = $('#channel').value;
  const filtering = !!(term || channel);
  let count = 0;
  const scope = tab === 'log' ? '#log' : '#open, #grey, #codes';
  for (const section of document.querySelectorAll(scope)) {
    for (const item of section.querySelectorAll('.row, .code, .wait')) {
      const match = (!channel || item.dataset.channel === channel) &&
        (!term || item.textContent.toLowerCase().includes(term));
      item.hidden = !match;
      if (match) count++;
    }
    for (const block of section.querySelectorAll('.list,.waits')) {
      block.hidden = !block.querySelector(':scope > :not([hidden])');
      if (block.previousElementSibling?.classList.contains('section-head'))
        block.previousElementSibling.hidden = block.hidden;
    }
    for (const button of section.querySelectorAll('[data-ackall], .empty')) button.hidden = filtering;
  }
  $('#matched').hidden = !filtering;
  $('#matched').textContent = count ? plural(count, 'match', 'matches') : 'No matches in this view.';
}

function row(i, { log = false } = {}) {
  const cat = state.categories[i.category]?.label || i.category;
  const contextOnly = i.source === 'whatsapp' && i.replyContext !== 'professional';
  const wants = !log && !contextOnly && (i.replyNeeded || i.category === 'reply');
  const chips = [
    i.provider === 'outlook' ? '<span class="chip">Outlook' + (i.mailbox ? ' · ' + esc(i.mailbox === 'me' ? 'Primary Inbox' : i.mailbox) : '') + '</span>' : '',
    i.source === 'whatsapp' ? '<span class="chip">WhatsApp</span>' : i.provider === 'outlook' ? '' : '<span class="chip">Gmail</span>',
    contextOnly && !i.unsorted
      ? '<span class="chip" title="No automatic reply draft in Hestia">' + (i.replyContext === 'personal' ? 'Personal' : 'Unclassified') + ' · context only</span>' : '',
    !contextOnly && i.replyNeeded ? (i.handedAt ? '<span class="chip wants" title="Hestia has a thread with a drafted reply">→ Hestia</span>' : '<span class="chip wants">reply needed</span>') : '',
    i.answers?.length ? `<span class="chip wants" title="${esc(i.answers.map((a) => `${a.person}: ${a.waitingOn}`).join(' · '))}">answers Waiting For</span>` : '',
    i.mentionsMe ? '<span class="chip">mentions you</span>' : '',
    i.project ? `<span class="chip project">${esc(i.project)}</span>` : '',
    (contextOnly || i.replyNeeded) && i.category === 'reply' ? '' : `<span class="chip">${esc(cat)}</span>`,
    i.deadline ? `<span class="chip">due ${esc(i.deadline)}</span>` : '',
    i.knownAs?.length && !i.project ? `<span class="chip" title="In your notes">${esc(i.knownAs[0])}</span>` : '',
    i.files?.length ? `<span class="chip">${plural(i.files.length, 'file', 'files')}</span>` : '',
    log ? `<span class="chip done">${i.state === 'acknowledged' ? 'acknowledged' : i.state === 'answered' ? 'answered on the phone' : 'read elsewhere'} · ${when(i.doneAt)}</span>` : '',
  ].join('');
  return `<div class="row${wants ? ' wants' : ''}" data-id="${esc(i.id)}" data-channel="${channelOf(i)}">
    <button class="top" data-open aria-expanded="${openText.has(i.id)}"><span class="from">${esc(i.fromName)}</span><span class="subject">${esc(i.subject)}</span></button>
    <div class="summary" data-open>${esc(i.summary)}</div>
    ${i.reason ? `<div class="reason">${esc(i.reason)}</div>` : ''}
    <div class="meta">${chips}</div>
    <div class="side"><span class="when">${when(i.date)}</span>${log ? '' : '<button class="ack" aria-label="Acknowledge" title="Acknowledge">✓</button>'}</div>
    ${openText.has(i.id) ? '<div class="text">Loading…</div>' : ''}
  </div>`;
}

async function loadCode(el, id) {
  try {
    const { code } = await api(`/api/code/${id}`);
    el.querySelector('.digits').textContent = code || '—';
    el.dataset.code = code;
    if (code && document.activeElement === document.body) el.querySelector('button').focus();
  } catch (e) { el.querySelector('.digits').textContent = '—'; toast(e.message); }
}

function render() {
  if (!state) return;
  const codes = state.open.filter((i) => i.category === 'code');
  const main = state.open.filter((i) => i.category !== 'code' && !i.grey)
    .sort((a, b) => (b.replyNeeded - a.replyNeeded) || (b.important - a.important) || b.date - a.date);
  const grey = state.open.filter((i) => i.category !== 'code' && i.grey);
  const wants = main.filter(i => i.replyNeeded && (i.source !== 'whatsapp' || i.replyContext === 'professional')).length;

  document.querySelectorAll('.rail nav a').forEach(a => {
    a.classList.toggle('on', a.dataset.tab === tab);
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  $('#n-open').textContent = state.open.length || '';
  $('#n-log').textContent = state.log.length || '';
  $('#status').textContent = state.syncing ? 'syncing…' : `synced ${ago(state.lastSync)}${state.spam ? ` · ${state.spam} spam this week` : ''}`;

  const c = state.connected;
  const provider = {codex:'ChatGPT', claude:'Claude', anthropic:'Anthropic API'}[state.classificationProvider];
  $('#sort-provider').textContent = provider ? 'Sorting with ' + provider : c.ai ? 'AI sorting' : 'Rules only';
  if (state.history) {
    const {stored,pending,unavailable,withheld}=state.history;
    $('#status').textContent += ' · Since 1 Sep 2026 · '+stored+' saved · '+pending+' pending · '+withheld+' withheld · '+unavailable+' unavailable';
  }
  if (provider) $('#status').textContent += ' \u00b7 ' + provider;
  const warn = [!c.google && 'Personal Gmail sync is unavailable. Check Personal Gmail settings.', !c.ai && 'No AI connection. Sorting by rules only.', !c.brain && 'No copy of the brain found: no projects to assign.', state.lastError && `Last sync failed: ${state.lastError}`].filter(Boolean);
  if (state.classification) {
    const { error, retryAt } = state.classification;
    const when = retryAt > Date.now() ? ' after ' + new Date(retryAt).toLocaleTimeString() : '';
    warn.push(`${error} Pending work will retry on the next sorting cycle${when}.`);
  }
  $('#warn').hidden = !warn.length;
  $('#warn').innerHTML = warn.map(esc).join('<br>');

  const wa = state.whatsapp || { status: 'off' };
  $('#wa-link').hidden = !['off', 'loggedOut'].includes(wa.status);
  $('#wa-qr').hidden = wa.status !== 'qr';
  if (wa.status === 'qr') $('#wa-qr').innerHTML = `<p class="label">Link WhatsApp</p><p class="sub">On your phone: WhatsApp, Settings, Linked devices, Link a device, then scan this.</p><img src="${esc(wa.qr)}" alt="QR code" width="260" height="260">`;

  for (const s of ['codes', 'open', 'grey']) $('#' + s).hidden = tab !== 'open';
  $('#log').hidden = tab !== 'log';

  if (tab === 'log') {
    $('#title').textContent = 'What I read';
    $('#sub').textContent = 'Everything Hermes read that you finished or read elsewhere, last 30 days.';
  } else {
    $('#title').textContent = 'Inbox';
    $('#sub').textContent = state.open.length
      ? [main.length && plural(main.length, 'for you', 'for you'), wants && plural(wants, 'needs a reply', 'need a reply'), grey.length && `${grey.length} greyed`].filter(Boolean).join(' · ')
      : `Nothing unread. Hermes looks again every ${state.everyMin} minutes.`;
  }

  const shown = [...document.querySelectorAll('.code')].map((e) => e.dataset.id).join();
  if (codes.map((i) => i.id).join() !== shown) {
    $('#codes').innerHTML = codes.map((i) => `<div class="code" data-channel="${channelOf(i)}" data-id="${esc(i.id)}"><span class="digits">···</span><span class="who"><b>${esc(i.fromName)}</b>${esc(i.subject)}</span><button class="primary">Copy</button></div>`).join('');
    document.querySelectorAll('.code').forEach((el) => loadCode(el, el.dataset.id));
  }

  $('#open').innerHTML = main.length
    ? `<div class="section-head"><p class="label">For you</p>${main.length > 1 ? '<button class="ghost small" data-ackall="main">Acknowledge all</button>' : ''}</div><div class="list">${main.map((i) => row(i)).join('')}</div>`
    : (state.open.length ? '' : '<div class="empty">All read.</div>');
  $('#grey').innerHTML = grey.length
    ? `<div class="section-head"><p class="label">Greyed · ${grey.length}</p><span><button class="ghost small" data-toggle-grey>${showGrey ? 'Hide' : 'Show'}</button> <button class="small" data-ackall="grey">Acknowledge all greyed</button></span></div>${showGrey ? `<div class="list grey">${grey.map((i) => row(i)).join('')}</div>` : ''}`
    : '';
  const waits = state.waiting || [];
  const waitLine = (e) => `<div class="wait"><span class="chip${e.state === 'open' ? ' wants' : ' done'}">${e.kind === 'answered' ? 'answered' : 'asked'} · ${e.state === 'open' ? 'Hestia files it' : esc(e.result || 'filed')}</span> <b>${esc(e.person)}</b> ${esc(e.waitingOn)}${e.chaseBy ? ` <span class="when">chase by ${esc(e.chaseBy.replace(/\\\*$/, ''))}</span>` : ''}</div>`;
  $('#log').innerHTML = (waits.length ? `<div class="section-head"><p class="label">Waiting For, kept by Hermes</p></div><div class="waits">${waits.map(waitLine).join('')}</div>` : '')
    + (state.log.length ? `<div class="list">${state.log.map((i) => row(i, { log: true })).join('')}</div>` : '<div class="empty">Nothing finished yet.</div>');
  filterMessages();
  for (const id of openText) fillText(id);
}

async function fillText(id) {
  const el = document.querySelector(`.row[data-id="${CSS.escape(id)}"] .text`);
  if (!el || el.dataset.done) return;
  el.dataset.done = '1';
  if (textCache.has(id)) { el.textContent = textCache.get(id); return; }
  try { const t = await api(`/api/text/${encodeURIComponent(id)}`); textCache.set(id, `${t.from}\n\n${t.text}${t.files?.length ? `\n\nFiles: ${t.files.join(', ')}` : ''}`); el.textContent = textCache.get(id); }
  catch (e) { el.textContent = 'Could not load: ' + e.message; }
}

async function refresh() {
  try { state = await api('/api/state'); render(); } catch { $('#status').textContent = 'Hermes is not answering'; }
}

async function ack(ids) {
  if (!ids.length) return;
  state.open = state.open.filter((i) => !ids.includes(i.id));
  render();
  try { const r = await api('/api/ack', { ids }); if (r.failed?.length) toast(`${r.failed.length} not marked read in Gmail`); } catch (e) { toast(e.message); }
  refresh();
}

window.addEventListener('hashchange', () => { tab = location.hash === '#read' ? 'log' : 'open'; render(); });

document.addEventListener('click', async (e) => {
  const t = e.target;
  if (t.id === 'sync') { t.disabled = true; $('#status').textContent = 'syncing…'; try { await api('/api/sync', {}); } catch (err) { toast(err.message); } t.disabled = false; refresh(); return; }
  if (t.id === 'wa-link') { t.disabled = true; try { await api('/api/whatsapp/link', {}); } catch (err) { toast(err.message); } t.disabled = false; setTimeout(refresh, 1500); return; }
  if (t.matches('.ack')) return ack([t.closest('.row').dataset.id]);
  if (t.matches('[data-toggle-grey]')) { showGrey = !showGrey; render(); return; }
  if (t.dataset.ackall) {
    if ($('#find').value.trim() || $('#channel').value) return;
    const list = t.dataset.ackall === 'grey' ? state.open.filter((i) => i.grey && i.category !== 'code') : state.open.filter((i) => !i.grey && i.category !== 'code');
    return ack(list.map((i) => i.id));
  }
  if (t.closest('[data-open]')) { const id = t.closest('.row').dataset.id; openText.has(id) ? openText.delete(id) : openText.add(id); render(); return; }
  const code = t.closest('.code');
  if (code && t.matches('button') && code.dataset.code) {
    try { await navigator.clipboard.writeText(code.dataset.code); } catch { toast('Copying was not allowed here'); return; }
    code.remove();
    toast('Copied. The mail is in the bin.');
    try { await api(`/api/code/${code.dataset.id}/copied`, {}); } catch (err) { toast(err.message); }
    refresh();
  }
});

$('#find').oninput = filterMessages;
$('#channel').onchange = filterMessages;
$('.rail-foot').open = window.matchMedia('(min-width: 721px)').matches;
refresh();
setInterval(refresh, 30_000);
