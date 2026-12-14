import {atomicText,digest,json,segment} from '../../record-files.mjs';
import {inspectText} from '../../atlas/guard.mjs';
import {extractCode,rulesFor} from './classify.mjs';

export const historyStart=Date.parse('2026-09-01T00:00:00+02:00');
const berlin=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',
  day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

export function eligibleMessage(m) {
  if (!m || typeof m.text!=='string' || typeof m.subject!=='string' || !Number.isFinite(m.date) ||
      m.date<historyStart || m.labels?.some(l=>['SPAM','TRASH','DRAFT'].includes(l))) return false;
  const text=[m.from,m.to,m.cc,m.subject,m.text].join('\n');
  return !extractCode(m.subject,m.text) && !inspectText(text) &&
    !/(?:[?&](?:access_token|refresh_token|id_token|token|password|signature)=|-----BEGIN .*PRIVATE KEY-----)/i.test(text);
}

// History never passes through triage. Save the original first, then its
// receipt. After a crash the same provider ID maps to the same file.
export async function importPage({root,provider,account,records,read,verify=async()=>{},save,limit=16}) {
  if (!account || !['Gmail','Outlook'].includes(provider)) throw Error('Invalid mailbox');
  const pending=Object.entries(records).filter(([,m])=>m.date>=historyStart && !m.receipt)
    .sort((a,b)=>a[1].date-b[1].date || a[0].localeCompare(b[0]));
  let imported=0,withheld=0;
  try {
    for (const [id,metadata] of pending.slice(0,limit)) {
      let m;
      try { m=await read(id); }
      catch(e) {
        if(e.status!==404) throw e;
        metadata.receipt={status:'unavailable'};
        withheld++;
        continue;
      }
      if (m.id!==id) throw Error('Provider returned a different message');
      await verify();
      const sent=!!(metadata.sent || metadata.fromMe);
      const date=metadata.date;
      if (!eligibleMessage({...m,date})) {
        metadata.receipt={status:'withheld'};
        withheld++;
        continue;
      }
      const key=digest(JSON.stringify([provider,account,id]));
      const stamp=berlin.format(date).replace(':','-');
      const category=sent?'sent':rulesFor(m).category;
      const base=category==='newsletter' ? 'Junk/'+stamp.slice(0,7) :
        ['Conversations',provider,segment(account),stamp.slice(0,4)].join('/');
      const file=base+'/'+stamp+' '+segment(m.subject,48)+' '+key.slice(0,16)+'.mail';
      const row={key,provider,account,id,threadId:m.threadId,date,sent,category,from:m.from,to:m.to,
        cc:m.cc ?? m.headers?.find(h=>h.name.toLowerCase()==='cc')?.value,subject:m.subject,text:m.text};
      if(m.attachments?.length) row.attachments=m.attachments.map(({part,name,type,size,inline})=>
        ({part,name,type,size,inline,key:digest(JSON.stringify([key,part]))}));
      const bytes=json(row);
      if (inspectText(bytes)) {metadata.receipt={status:'withheld'};withheld++;continue;}
      await atomicText(root,file,bytes);
      metadata.receipt={status:'stored',file,hash:digest(bytes),
        ...(row.attachments && {parts:row.attachments.map(({key,part})=>({key,part}))})};
      imported++;
    }
  } finally { if (imported || withheld) save(); }
  return {imported,withheld,remaining:pending.length-imported-withheld};
}

export function progress(rows) {
  const result={stored:0,withheld:0,unavailable:0,pending:0};
  for (const m of rows) if (m.date>=historyStart) {
    const key=m.receipt?.status || 'pending';
    result[key]=(result[key] || 0)+1;
  }
  return result;
}

// Resolve only completed, hash-verified body imports. Neither the provider's
// inbox nor a caller-supplied path can act as a file export.
export async function publishedMail(io,prefix='',{connections}={}) {
  const store=await io.json(prefix+'items.json');
  if (!store) return [];
  const mail=[];
  async function add(id,entry,provider,account) {
    const {status,file,hash}=entry.receipt || {};
    if (status!=='stored' || !file.startsWith('Conversations/')) return;
    if (!/^Conversations\/(?:Gmail|Outlook)\/[^/\\:]+\/\d{4}\/[^/\\:]+\.mail$/.test(file) ||
        file.split('/').some(s=>s.startsWith('.'))) throw Error('Invalid mail receipt');
    const text=await io.text(prefix+file);
    if (!text || digest(text)!==hash) throw Error('Missing or incomplete mail import');
    const row=JSON.parse(text);
    if (row.id!==id || provider!==row.provider || (account && account!==row.account) ||
        row.key!==digest(JSON.stringify([provider,row.account,id])) || !eligibleMessage(row)) throw Error('Invalid message identity');
    const {key,date,sent,subject,from,to,cc}=row;
    const channel=provider+':'+row.account;
    if (connections && (!row.account || !connections.includes(channel))) return;
    mail.push({key,provider,date,sent,subject,from,to,cc,text:row.text,...(connections && {channel})});
  }
  for (const [account,history] of Object.entries(store.gmailHistory || {}))
    for (const [id,m] of Object.entries(history.messages || {})) await add(id,m,'Gmail',account);
  for (const [id,m] of Object.entries(store.outlookHistory || {})) await add(id,m,'Outlook');
  return mail;
}

// A chat ID identifies the other party. It is never proof of which account
// received a message. Leave older unscoped messages out of employee views.
export function employeeChats(chats,connections) {
  const output=[];
  for(const m of Object.values(chats?.messages || {})) {
    if(typeof m?.account!=='string' || !/^\d{5,15}$/.test(m.account) ||
        !m.id || !m.chat || m.deleted || m.generated || m.automated ||
        m.category==='code' || typeof m.fromMe!=='boolean')continue;
    const channel='WhatsApp:'+m.account;
    if(!connections.includes(channel))continue;
    const subject=m.chatName || (!m.fromMe && m.from) || m.chat;
    const row={key:digest(JSON.stringify([channel,m.chat,m.id])),channel,subject,date:m.date,
      sent:m.fromMe,from:m.fromMe?channel:m.from,to:m.fromMe?subject:channel,
      text:m.text,replyContext:m.replyContext==='professional'?'professional':'personal'};
    if(eligibleMessage(row)) output.push(row);
  }
  return output;
}
