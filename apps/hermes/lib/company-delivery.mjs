import {findGmailSent} from './gmail-delivery.mjs';
import {readFileSync} from 'node:fs';
import {check,text,Refusal} from '../../agora/access.mjs';
import {createHash} from 'node:crypto';

const mailbox=s=>typeof s==='string' && /^[a-z0-9._%+'-]+@[a-z0-9.-]+$/i.test(s);
function gmailMessage(from,to,subject,content,id) {
  const encoded=s=>Buffer.from(s).toString('base64');
  // RFC 2047 caps each encoded word at 75 characters. Split only between
  // Unicode characters and fold continuation lines with one space.
  const chunks=[''];
  for(const char of subject) {
    if(Buffer.byteLength(chunks.at(-1)+char)>42) chunks.push('');
    chunks[chunks.length-1]+=char;
  }
  const header=chunks.map(s=> '=?UTF-8?B?'+encoded(s)+'?=').join('\r\n ');
  const message=[
    'From: '+from,'To: '+to,'Subject: '+header,
    'Message-ID: <'+id+'@atlas.invalid>','X-Atlas-Delivery: '+id,'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64','',encoded(content).match(/.{1,76}/g).join('\r\n')
  ].join('\r\n');
  return {raw:Buffer.from(message).toString('base64url')};
}

// Only operator-provisioned sending connections. Provider acceptance and actual
// delivery are separate outcomes. Check sent mail after an ambiguous response.
export function delivery(store,accounts,request=fetch) {
  const active=new Set();
  function connection({channel,to,subject,body}) {
    const adapter=accounts.find(a=>channel===(a.provider || 'Outlook')+':'+a.mailbox);
    check(adapter && mailbox(adapter.mailbox),'No sending connection for this mailbox',409);
    check(mailbox(to) && text(subject,240) && text(body,18000));
    const fingerprint=createHash('sha256').update(JSON.stringify([channel,to,subject,body])).digest('hex');
    const receipt='Delivery/'+fingerprint+'.json';
    const gmail=adapter.provider==='Gmail';
    const base=(gmail?'https://gmail.googleapis.com/gmail/v1/users/':'https://graph.microsoft.com/v1.0/users/')+
      encodeURIComponent(adapter.mailbox);
    const token=text(readFileSync(adapter.tokenFile,'utf8'),20000);
    async function call(path,body) {
      return request(base+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(20000),
        headers:{'content-type':'application/json',authorization:'Bearer '+token},
        ...(body && {body:JSON.stringify(body)})});
    }
    return {receipt,call,gmail,adapter};
  }
  async function sent({call,gmail},ids) {
    const get=async path=>{
      const response=await call(path);
      if(!response.ok) throw Error('Sent folder unavailable');
      return response.json();
    };
    if(gmail) return (await findGmailSent(get,ids))?.messageId;
    // A miss in this bounded window is inconclusive, including on send-only grants.
    const page=await get('/mailFolders/sentitems/messages?$select=id,internetMessageHeaders&$top=50&$orderby=sentDateTime%20desc');
    return page.value.find(m=>m.internetMessageHeaders?.some(h=>
      h.name.toLowerCase()==='x-atlas-delivery' && ids.includes(h.value)))?.id;
  }
  async function checkPrior(c,verify,afterSend=false) {
    const prior=store.load(c.receipt);
    if(!prior) return;
    check(prior.state==='unknown' && prior.id,'Already accepted by the provider.',409);
    const providerId=await sent(c,prior.attempts || [prior.id]).catch(()=>null);
    verify();
    if(providerId) {
      store.save(c.receipt,{...prior,state:'accepted',providerId});
      if(afterSend) return true;
      throw new Refusal('Found the previous message in Sent. No new message was sent.',409);
    }
    return prior;
  }
  // Serialize the lookup and the attempt together. Only a separate, authenticated
  // review showing duplicate risk may authorize another attempt.
  async function exclusive(c,fn) {
    check(!active.has(c.receipt),'A delivery check is in progress.',409);
    active.add(c.receipt);
    try {return await fn();} finally {active.delete(c.receipt);}
  }
  const send=async (action,id,{retry,verify=()=>{}}={})=>{
    const {channel,to,subject,body}=action;
    check(/^[a-z0-9-]+$/.test(id));
    const c=connection(action);
    return exclusive(c,async()=>{
      const prior=await checkPrior(c,verify);
      verify();
      check((prior?.id ?? null)===(retry ?? null),'Check sent mail before risking a duplicate.',409);
      const message={subject,body:{contentType:'Text',content:body},toRecipients:[{emailAddress:{address:to}}],
        internetMessageHeaders:[{name:'x-atlas-delivery',value:id}]};
      const payload=c.gmail?gmailMessage(c.adapter.mailbox,to,subject,body,id):{message,saveToSentItems:true};
      const attempts=[...(prior?.attempts || (prior?[prior.id]:[])),id];
      store.save(c.receipt,{state:'unknown',at:Date.now(),id,attempts,channel});
      let accepted=false;
      try {
        const result=await c.call(c.gmail?'/messages/send':'/sendMail',payload);
        if(result.status===(c.gmail?200:202)) {
          const providerId=c.gmail?check((await result.json()).id):undefined;
          store.save(c.receipt,{state:'accepted',at:Date.now(),id,attempts,channel,providerId});
          accepted=true;
        }
      } catch { /* The provider may have accepted the message. */ }
      if(!accepted) {
        verify();
        if (await checkPrior(c,verify,true)===true) return;
        throw new Refusal('Delivery unconfirmed. Check sent mail before trying again.',409);
      }
    });
  };
  send.inspect=async (action,verify)=>{
    const c=connection(action);
    return exclusive(c,async()=>(await checkPrior(c,verify))?.id);
  };
  return send;
}
