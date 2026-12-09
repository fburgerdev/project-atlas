const dialog = document.querySelector('#outlook-settings');
const account = document.querySelector('#outlook-account');
const notice = document.querySelector('#outlook-notice');
function element(tag, text, parent = account) {
  const node = document.createElement(tag);
  node.textContent = text; parent.append(node); return node;
}
async function call(action, data) {
  const r = await fetch('/api/outlook/'+action,data === undefined ? {} : { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) });
  const result = await r.json();
  if (!r.ok) throw new Error(result.error);
  return result;
}
function button(label, fn, parent) {
  const b = element('button',label,parent);
  b.onclick = async () => {
    b.disabled = true; notice.replaceChildren();
    try { await fn(); } catch (e) { notice.textContent=e.message; }
    finally { b.disabled=false; }
  };
}
async function render() {
  const s = await call('status');
  account.replaceChildren();
  if (!s.configured) {
    element('p','Set HERMES_MICROSOFT_CLIENT_ID on the Hermes host or hand over the microsoft-client-id connection in Atlas. Restart Hermes after configuring it.');
    return;
  }
  async function connect(kind) {
    const sign = await call('connect',{kind});
    account.replaceChildren();
    const p = element('p','Enter code '+sign.code+' at ');
    const a = element('a','Microsoft sign-in',p);
    a.href=sign.url; a.target='_blank'; a.rel='noopener noreferrer';
    button('Check sign-in',async()=>{
      const result = await call('finish',{});
      if (result.pending) notice.textContent='Complete sign-in at Microsoft, then check again.';
      else await render();
    });
    button('Back', render);
  }
  if (!s.account) {
    button('Connect work or school account',()=>connect('work'));
    button('Connect personal account',()=>connect('personal'));
    return;
  }
  element('p',s.account);
  for (const box of s.mailboxes) {
    const p = element('p',box.name === 'me' ? 'Primary Inbox' : box.name);
    if (box.error) element('span',' · '+box.error,p);
    if (box.name !== 'me') button('Remove',async()=>{ await call('remove',{mailbox:box.name}); await render(); },p);
  }
  if (s.kind === 'work') {
    const label=element('label','Shared mailbox email ');
    const input=element('input','',label); input.type='email';
    button('Add mailbox',async()=>{ await call('add',{mailbox:input.value}); await render(); });
  } else element('p','Shared mailboxes require a work or school account.');
  button('Reconnect',()=>connect(s.kind));
  button('Disconnect',async()=>{ await call('disconnect',{}); await render(); });
}
document.querySelector('#outlook-open').onclick=async()=>{
  dialog.showModal(); notice.replaceChildren();
  try { await render(); } catch (e) { notice.textContent=e.message; }
};
document.querySelector('#outlook-close').onclick=()=>dialog.close();
