import fs from 'node:fs';
import {safeFile,digest} from '../../record-files.mjs';
import {publishedFiles} from '../../retirement.mjs';

const berlin=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit'});
const address=p=>p.email?.trim().toLowerCase();

// Monthly, only complete months. Never invoke a provider API. Keep active
// inbox and wait references, ambiguous participants and new correspondence.
export async function expireMail(root,store,home,now=Date.now()) {
  const month=berlin.format(now);
  const data=store.data;
  if(!home || data.retentionMonth===month) return;
  const [year,m]=month.split('-').map(Number);
  const cutoff=berlin.format(Date.UTC(year,m-4,1,12));
  const mail=[...Object.values(data.gmailHistory||{}).flatMap(h=>Object.entries(h.messages || {})),
    ...Object.entries(data.outlookHistory || {})];
  if(!mail.length || Object.values(data.gmailHistory||{}).some(h=>h.cursor)) return;
  const backup=await publishedFiles(home,'hermes');
  if(!backup) return;
  const directory=JSON.parse(fs.readFileSync(await safeFile(root,'contacts.json'),'utf8'));
  if(!Array.isArray(directory.imported)) return;
  const keep=new Set(directory.imported.flatMap(p=>p.emails || []).map(email=>address({email})));
  const linked=new Set([...Object.values(data.items||{}).map(i=>i.id),...(data.waiting||[]).map(w=>w.ref)]);
  for(const item of Object.values(data.items||{})) if(item.messageId) linked.add(item.messageId);
  for(const [account,history] of Object.entries(data.gmailHistory||{}))
    for(const id of Object.keys(history.messages||{})) if(linked.has('gmail-'+account+'-'+id)) linked.add(id);
  for(const [id,row] of mail) {
    if(linked.has(id) || !Number.isFinite(row.date) || berlin.format(row.date)>=cutoff)
      for(const participant of row.participants||[]) keep.add(address(participant));
  }
  const candidates=[];
  let pending=false;
  for(const [id,row] of mail) {
    const {status,file,hash}=row.receipt || {};
    if(status!=='stored' || !Number.isFinite(row.date) || berlin.format(row.date)>=cutoff || linked.has(id)) continue;
    const junk=/^Junk\/\d{4}-\d{2}\/[^/]+\.mail$/.test(file);
    if(!junk && !/^Conversations\/(?:Gmail|Outlook)\/[^/]+\/\d{4}\/[^/]+\.mail$/.test(file)) continue;
    const people=(row.participants || []).map(address);
    if(!junk && (!directory.imported.length || people.length!==1 || !people[0] || keep.has(people[0]))) continue;
    const target=await safeFile(root,file);
    candidates.push({id,row,target,people,file,hash});
  }
  for(let n=0;n<candidates.length;n+=100) {
    const changes=[];
    for(const {id,row,target,people,file,hash} of candidates.slice(n,n+100)) {
      const bytes=fs.readFileSync(target);
      if(!backup.matches(file,bytes) || digest(bytes)!==hash || JSON.parse(bytes).id!==id) {pending=true;continue;}
      if(Object.values(data.approvedContacts||{}).some(p=>p.emails?.some(email=>people.includes(address({email}))))) continue;
      changes.push({row,target,before:{...row},hash});
    }
    // Commit the tombstones first. A crash can leave an orphan, never a
    // published receipt that points at a file deliberately removed here.
    for(const {row,hash} of changes) {
      row.receipt={status:'expired',backup:backup.sha,hash};
      row.participants=[];
    }
    if(!changes.length) continue;
    try {store.save();} catch(e) {
      for(const {row,before} of changes) Object.assign(row,before);
      throw e;
    }
    for(const {target} of changes) fs.unlinkSync(target);
  }
  if(!pending) {data.retentionMonth=month;store.save();}
}
