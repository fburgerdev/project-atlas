const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
let categories = {};
let view;
let stateVersion = 0, feedVersion = 0, instructionsVersion = 0;
let nextBefore = null, pageCount = 1;

async function api(url, post = false) {
  const request = {cache:'no-store', headers:{'X-Hermes-UI':'1'}};
  if (post) Object.assign(request, {method:'POST', body:'{}', headers:{...request.headers, 'Content-Type':'application/json'}});
  const response = await fetch(url, request);
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

const format = new Intl.DateTimeFormat(undefined, {dateStyle:'medium', timeStyle:'short'});
const when = time => time && Number.isFinite(new Date(time).getTime()) ? format.format(new Date(time)) : '—';
const providers = {gmail:'Gmail', outlook:'Outlook', whatsapp:'WhatsApp', mail:'Gmail'};
function record(item, event) {
  const code = item.category === 'code';
  const subject = code ? 'Login code' : item.subject;
  const sourceKey = item.provider || item.source || (event?.type === 'removed' ? '' : 'mail');
  const provider = providers[sourceKey] || sourceKey || 'Source unavailable';
  const box = item.mailboxName || item.mailbox;
  const source = [provider, box === 'me' ? 'Primary Inbox' : box].filter(Boolean).join(' · ');
  const category = categories[item.category]?.label || item.category;
  const flags = [item.important && 'Important', item.replyNeeded && 'Reply needed', item.handedAt && 'Sent to Hestia',
    item.answers?.length && 'Answers Waiting For', item.mentionsMe && 'Mentions you', item.grey && 'Low priority',
    item.unsorted && 'Awaiting classification', item.files?.length && (item.files.length + ' files')].filter(Boolean);
  const classification = item.sortedBy === 'ai' ? 'AI' : item.sortedBy === 'rules' ? 'Rules' : item.sortedBy;
  const reason = !code && item.reason;
  const fields = [['Message ID',item.id],['Source',source],['Sender',item.fromName],['Email',item.fromEmail],
    ['Received',item.date && when(item.date)],['Category',category],['Status',item.state],['Classified by',classification],
    ['Reason',reason],['Summary',!code && item.summary],['Project',item.project],['Deadline',item.deadline],['Flags',flags.join(' · ')],
    ['Files',!code && item.files?.join(', ')],['Known as',!code && item.knownAs?.join(', ')],
    ['Processed',item.doneAt && when(item.doneAt)],['Account',item.account],
    ['Conversation',item.conversationId || item.threadId],['Published',event && when(event.changedAt)],['Change',event?.type]];
  const key = event ? JSON.stringify([event.changedAt,event.type,item.id]) : item.id;
  const title = subject || item.fromName || item.id;
  return `<details class="record" data-key="${esc(key)}"><summary>
    <span class="source"><span class="kicker">${esc(source)}</span><span class="stamp">${esc(when(event?.changedAt || item.date))}</span></span>
    <span class="body"><strong>${esc(title)}</strong><span class="preview">${esc([item.fromName !== title && item.fromName,!code && item.summary].filter(Boolean).join(' · '))}</span></span>
    <span class="category">${esc([event?.type,category,item.state].filter(Boolean).join(' · '))}</span></summary>
    <dl class="detail">${fields.filter(([,v])=>v).map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>').join('')}</dl></details>`;
}

function replaceRecords(el, html, empty) {
  const expanded = new Set([...el.querySelectorAll('details[open]')].map(d=>d.dataset.key));
  const focused = document.activeElement?.closest('details');
  const focusKey = el.contains(focused) ? focused.dataset.key : null;
  el.innerHTML = html || '<p class="empty">'+esc(empty)+'</p>';
  for (const d of el.querySelectorAll('details')) {
    d.open = expanded.has(d.dataset.key);
    if (d.dataset.key === focusKey) d.firstElementChild.focus({preventScroll:true});
  }
}

async function refreshState() {
  const version = ++stateVersion;
  try {
    const s = await api('/api/state');
    if (version !== stateVersion) return;
    categories = s.categories || {};
    const records = s.processed ?? [...s.open,...s.log].sort((a,b)=>b.date-a.date);
    const seen = new Set();
    const items = records.filter(record => {
      if (seen.has(record.id)) return false;
      seen.add(record.id);
      return true;
    });
    replaceRecords($('stream'),items.map(i=>record(i)).join(''),'No messages processed yet.');
    $('count').textContent = items.length + (items.length === 1 ? ' message' : ' messages');
    $('last').textContent = s.syncing ? 'Checking sources…' : s.lastSync ? 'Last check '+when(s.lastSync) : '';
    $('warning').textContent = s.lastError ? 'Last check reported an error · '+s.lastError : '';
    $('google').textContent = s.connected?.google ? 'Connected' : 'Disconnected';
    const wa = s.whatsapp || {status:'off'};
    $('wa-status').textContent = [wa.status,wa.error].filter(Boolean).join(' · ');
    $('wa-link').hidden = !['off','loggedOut'].includes(wa.status);
    $('wa-qr').hidden = wa.status !== 'qr' || !wa.qr;
    const image = $('wa-qr').querySelector('img');
    if ($('wa-qr').hidden) image.removeAttribute('src');
    else if (image.getAttribute('src') !== wa.qr) image.src = wa.qr;
  } catch (e) {
    if (version !== stateVersion) return;
    $('stream').replaceChildren(); $('count').textContent = 'Messages unavailable'; $('last').textContent = '';
    $('google').textContent = $('wa-status').textContent = 'Status unavailable';
    $('wa-qr').hidden = $('wa-link').hidden = true;
    $('wa-qr').querySelector('img').removeAttribute('src');
    $('warning').textContent = 'Could not refresh messages · '+e.message;
  }
}

async function refreshFeed(older = false) {
  const version = ++feedVersion;
  $('more').disabled = true;
  try {
    let cursor = older ? nextBefore : null;
    let html = '', pages = 0;
    do {
      const page = await api('/api/changelog'+(cursor ? '?before='+encodeURIComponent(cursor) : ''));
      if (version !== feedVersion || view !== 'changelog') return;
      html += page.changes.map(e=>record(e.item || e,e)).join('');
      cursor = page.nextBefore;
      pages++;
    } while (!older && cursor && pages < pageCount);
    if (older) $('events').insertAdjacentHTML('beforeend',html);
    else replaceRecords($('events'),html,'No changes published yet.');
    pageCount = older ? pageCount+1 : pages;
    nextBefore = cursor;
    $('more').hidden = !cursor;
    $('feed-status').textContent = '';
  } catch (e) {
    if (version !== feedVersion) return;
    $('events').replaceChildren(); $('more').hidden = true; pageCount = 1;
    $('feed-status').textContent = 'Could not load published changes · '+e.message;
  } finally { if (version === feedVersion) $('more').disabled = false; }
}

async function instructions() {
  const version = ++instructionsVersion;
  $('instructions').textContent = 'Loading instructions…';
  try {
    const result = await api('/api/instructions');
    if (version !== instructionsVersion) return;
    $('instructions').innerHTML = result.instructions.map(i=>'<details><summary>'+esc(i.name)+'</summary><pre>'+esc(i.text)+'</pre></details>').join('') || 'No instructions available.';
  } catch { if (version === instructionsVersion) $('instructions').textContent = 'Instructions unavailable.'; }
}

function navigate() {
  const hash = location.hash.slice(1);
  view = ['changelog','settings'].includes(hash) ? hash : 'messages';
  for (const link of document.querySelectorAll('nav a')) {
    const id = link.hash.slice(1);
    $(id).hidden = id !== view;
    if (id === view) {
      link.setAttribute('aria-current','page');
      $('title').textContent = link.textContent;
      document.title = link.textContent + ' · Hermes';
    } else link.removeAttribute('aria-current');
  }
  refreshState();
  if (view === 'changelog') refreshFeed();
  else { feedVersion++; $('events').replaceChildren(); pageCount = 1; nextBefore = null; $('more').hidden = true; }
  if (view === 'settings') instructions();
}

$('more').onclick = () => refreshFeed(true);
$('sync').onclick = async () => {
  $('sync').disabled = true; $('sync').setAttribute('aria-busy','true');
  $('feedback').textContent = 'Checking sources…'; delete $('feedback').dataset.error;
  try {
    const result = await api('/api/sync',true);
    if (result.ok === false || result.errors?.length) throw new Error(result.errors?.join(' · ') || 'Source check failed');
    $('feedback').textContent = 'Message check complete.';
  } catch (e) {
    $('feedback').dataset.error = '';
    $('feedback').textContent = 'Could not check every source · '+e.message;
  } finally {
    await Promise.all([refreshState(),refreshFeed()]);
    $('sync').disabled = false; $('sync').removeAttribute('aria-busy');
  }
};
$('wa-link').onclick = async () => {
  $('wa-link').disabled = true;
  try { await api('/api/whatsapp/link',true); await refreshState(); }
  catch (e) { $('feedback').textContent = 'WhatsApp linking failed · '+e.message; }
  finally { $('wa-link').disabled = false; }
};
window.addEventListener('hashchange', navigate);
navigate();
setInterval(() => {
  refreshState();
  if (view === 'changelog' && !$('more').disabled) refreshFeed();
},30000);
