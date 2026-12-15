import {createHash,randomUUID} from 'node:crypto';

// The Message-ID links a provider result to an exact Atlas attempt.
export async function findGmailSent(request,ids) {
  for(const id of ids) {
    const q='in:sent rfc822msgid:'+id+'@atlas.invalid';
    const result=await request('/messages?'+new URLSearchParams({q,maxResults:'2'}));
    if(result.messages?.[0]?.id) return {messageId:result.messages[0].id,threadId:result.messages[0].threadId};
  }
}

// Hestia keeps its local OAuth transport. Hermes owns the delivery protocol.
// The caller serializes access to one draft and persists the receipt alongside it.
export async function deliverDraft({mail,version,account,previous,retry,saveDraft,request,persist}) {
  const {draftId,attachments=[],...fields}=mail;
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const fingerprint=hash(JSON.stringify([account,version,fields,attachments.map(a=>[a.name,a.type,hash(a.data)])]));
  if (previous && previous.fingerprint!==fingerprint)
    throw Error('A previous send is unconfirmed and the message or account changed. Check Sent before proceeding.');
  const attempts=previous?.attempts || [];
  const findSent=ids=>findGmailSent(request,ids);
  const uncertain=token=>Object.assign(Error('Gmail could not confirm the previous send. Check Sent. Sending again could send a duplicate.'),{retryToken:token});
  if(previous) {
    const found=await findSent(attempts).catch(()=>null);
    if(found) return found;
    if(!previous.token || retry!==previous.token) throw uncertain(previous.token);
  }
  const id=randomUUID();
  const saved=await saveDraft({...fields,attachments,draftId:previous?undefined:draftId,messageId:id+'@atlas.invalid'});
  if(!saved?.draftId) throw Error('Gmail did not confirm the draft.');
  const pending={attempts:[...attempts,id],fingerprint,token:randomUUID()};
  await persist(pending);
  try {
    const sent=await request('/drafts/send',{method:'POST',body:{id:saved.draftId}});
    if(sent?.id) return {messageId:sent.id,threadId:sent.threadId};
  } catch { /* The provider may already have accepted the draft. */ }
  const found=await findSent(pending.attempts).catch(()=>null);
  if(found) return found;
  throw uncertain(pending.token);
}
