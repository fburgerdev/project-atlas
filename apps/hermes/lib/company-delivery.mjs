import {readFileSync} from 'node:fs';
import {check,text,Refusal} from '../../agora/access.mjs';
import {createHash} from 'node:crypto';

// Dedicated company connections. Never reuse a personal account or a read
// grant for sending. The operator supplies a separately scoped Graph token.
export function delivery(store,accounts,request=fetch) {
  return async ({channel,to,subject,body},id)=>{
    const adapter=accounts.find(a=>channel==='Outlook:'+a.mailbox);
    check(adapter && /^[^\s/@]+@[^\s/@]+$/.test(adapter.mailbox),'No sending connection for this mailbox',409);
    const token=text(readFileSync(adapter.tokenFile,'utf8'),20000);
    const fingerprint=createHash('sha256').update(JSON.stringify([channel,to,subject,body])).digest('hex');
    const receipt='Delivery/'+fingerprint+'.json';
    const prior=store.load(receipt);
    check(!prior,prior?.state==='accepted'?'Already accepted by Outlook.':'Check Outlook before risking a duplicate.',409);
    store.save(receipt,{state:'unknown',at:Date.now(),id,channel});
    const message={subject,body:{contentType:'Text',content:body},toRecipients:[{emailAddress:{address:to}}],
      internetMessageHeaders:[{name:'x-atlas-delivery',value:id}]};
    try {
      const result=await request('https://graph.microsoft.com/v1.0/users/'+encodeURIComponent(adapter.mailbox)+'/sendMail',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'content-type':'application/json',
          authorization:'Bearer '+token},body:JSON.stringify({message,saveToSentItems:true})});
      if(result.status!==202) throw Error();
      store.save(receipt,{state:'accepted',at:Date.now(),id,channel});
    } catch {throw new Refusal('Delivery unconfirmed. Check Outlook before trying again.',409);}
  };
}
