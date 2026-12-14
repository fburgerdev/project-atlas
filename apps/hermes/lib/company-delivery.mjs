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
    'X-Atlas-Delivery: '+id,'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64','',encoded(content).match(/.{1,76}/g).join('\r\n')
  ].join('\r\n');
  return {raw:Buffer.from(message).toString('base64url')};
}

// Only operator-provisioned sending connections. Provider acceptance and actual
// delivery are separate outcomes. Check sent mail after an ambiguous response.
export function delivery(store,accounts,request=fetch) {
  return async ({channel,to,subject,body},id)=>{
    const adapter=accounts.find(a=>channel===(a.provider || 'Outlook')+':'+a.mailbox);
    check(adapter && mailbox(adapter.mailbox),'No sending connection for this mailbox',409);
    check(mailbox(to) && /^[a-z0-9-]+$/.test(id) && text(subject,240) && text(body,18000));
    const token=text(readFileSync(adapter.tokenFile,'utf8'),20000);
    const fingerprint=createHash('sha256').update(JSON.stringify([channel,to,subject,body])).digest('hex');
    const receipt='Delivery/'+fingerprint+'.json';
    const prior=store.load(receipt);
    check(!prior,prior?.state==='accepted'?'Already accepted by the provider.':'Check sent mail before risking a duplicate.',409);
    const gmail=adapter.provider==='Gmail';
    const sender=encodeURIComponent(adapter.mailbox);
    const url=gmail?'https://gmail.googleapis.com/gmail/v1/users/'+sender+'/messages/send':
      'https://graph.microsoft.com/v1.0/users/'+sender+'/sendMail';
    const message={subject,body:{contentType:'Text',content:body},toRecipients:[{emailAddress:{address:to}}],
      internetMessageHeaders:[{name:'x-atlas-delivery',value:id}]};
    const payload=gmail?gmailMessage(adapter.mailbox,to,subject,body,id):{message,saveToSentItems:true};
    store.save(receipt,{state:'unknown',at:Date.now(),id,channel});
    try {
      const result=await request(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
        headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(payload)});
      if(result.status!==(gmail?200:202)) throw Error();
      const providerId=gmail?check((await result.json()).id):undefined;
      store.save(receipt,{state:'accepted',at:Date.now(),id,channel,providerId});
    } catch {throw new Refusal('Delivery unconfirmed. Check sent mail before trying again.',409);}
  };
}
