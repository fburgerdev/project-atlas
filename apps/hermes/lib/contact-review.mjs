import {digest,segment} from '../../record-files.mjs';

const canonical=s=>String(s||'').trim().normalize('NFC').toLowerCase();
const tel=s=>s.replace(/\D/g,'').replace(/^00/,'');
export function suggestedContacts(data,chats,imported,account,now=Date.now()) {
  const identities=new Set([...imported,...Object.values(data.approvedContacts || {})].flatMap(p=>
    [...(p.emails||[]).map(canonical),...(p.phones||[]).map(tel)]));
  const pending=new Map();
  function add(value,name,date,phone=false) {
    const identity=canonical(value);
    if(!identity || identities.has(identity) || !Number.isFinite(date) ||
      (!phone && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity) || /^(no-?reply|notifications?|mailer-daemon)@/i.test(identity)))) return;
    const id=digest(identity);
    const row=pending.get(id) || {id,identity,phone,title:String(name||identity).trim().slice(0,120),last:0,count:0};
    row.last=Math.max(date,row.last);
    row.count++;
    pending.set(id,row);
  }
  for(const entry of [...Object.values(data.gmailHistory?.[account]?.messages || {}),...Object.values(data.outlookHistory || {})]) {
    if(!entry.receipt?.file?.startsWith('Conversations/')) continue;
    for(const p of entry.participants || []) add(p.email,p.name,entry.date);
  }
  for(const m of Object.values(chats.messages || {})) {
    if(!m.group && /^\d+@(?:s\.whatsapp\.net|c\.us)$/.test(m.chat))
      add(m.chat.split('@')[0],chats.names?.[m.chat] || m.chatName,m.date,true);
  }
  return [...pending.values()].filter(r=>r.last>=now-93*86400000 && !(data.contactLater?.[r.id]>now))
    .sort((a,b)=>b.count-a.count || b.last-a.last || a.id.localeCompare(b.id));
}

// Re-read evidence under the current grant. Only this batch can revise its
// own decisions, and only while the same sender is still in scope.
export function reviewBatch(data,chats,imported,account,batch) {
  if(typeof batch !== 'string' || !/^[\w-]{1,100}$/.test(batch)) throw Error('Invalid batch');
  const previous = Object.entries(data.contactReviews || {}).filter(([,r]) =>
    r.batch === batch && r.account === account);
  const approvedContacts = {...data.approvedContacts}, contactLater = {...data.contactLater};
  const managed = new Set();
  for(const [id] of previous) {
    if(approvedContacts[id]) managed.add(approvedContacts[id].id);
    delete approvedContacts[id];
    delete contactLater[id];
  }
  const rows = suggestedContacts({...data,approvedContacts,contactLater}, chats,
    imported.filter(p=>!managed.has(p.id)), account);
  return rows.map(row=>{
    const receipt = data.contactReviews?.[row.id];
    return receipt?.batch === batch && receipt.account === account
      ? {...row,previous:receipt.decision,revision:receipt.revision} : row;
  });
}

export function decideContacts(store,candidates,{ids,decision,batch,revisions},now=Date.now(),account) {
  if(!['personal','work','later'].includes(decision) || !Array.isArray(ids) || !ids.length || ids.length>50 ||
     new Set(ids).size!==ids.length) throw Error('Invalid contact selection');
  const rows=ids.map(id=>candidates.find(r=>r.id===id));
  if(rows.some(r=>!r || (batch && (r.revision || 0) !== revisions?.[r.id]))) throw Error('Contact selection changed');
  const data=store.data;
  for(const row of rows) {
    if(batch) (data.contactReviews??={})[row.id]={batch,account,decision,revision:(row.revision || 0)+1};
    else if(data.contactReviews) delete data.contactReviews[row.id];
    if(decision==='later' && data.approvedContacts) delete data.approvedContacts[row.id];
    if(decision==='later') (data.contactLater??={})[row.id]=now+30*86400000;
    else (data.approvedContacts??={})[row.id]={id:'person-'+row.id.slice(0,32),type:'person',
      title:row.title || row.identity,emails:row.phone?[]:[row.identity],phones:row.phone?[row.identity]:[],
      classification:decision,managedByReview:true,aliases:[segment(row.title || row.identity,48)+' ('+row.id.slice(0,12)+')'],parentId:null};
  }
  store.save();
}
