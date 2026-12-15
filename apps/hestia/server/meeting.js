// One mail artifact offers alternatives for one booking. Only the authenticated
// mail button selects a slot. The agent can prepare a draft but cannot send it.
import * as chronos from './chronos.js';
import * as store from './store.js';

const iso=/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::00)?(?:Z|[+-]\d\d:\d\d)$/;
const stamp=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',dateStyle:'medium',timeStyle:'short'});
const hash=value=>chronos.digest(JSON.stringify(value));

export function meetingOptions(mail) {
  if(!mail.slots?.length || mail.slots.length>6 || !mail.subject.trim() || !mail.to.trim() ||
    !mail.body.includes('{{slot}}') || !mail.replyToThreadId)
    throw Error('A scheduling reply needs a recipient, subject, Gmail conversation, one to six times and {{slot}} in the body.');
  return mail.slots.map(slot=>{
    const [start,end,extra]=slot.split(/\s+/);
    const valid=s=>iso.test(s) && Number.isFinite(Date.parse(s)) &&
      new Date(s.slice(0,10)).toISOString().slice(0,10)===s.slice(0,10);
    if(extra || !valid(start) || !valid(end) || Date.parse(end)<=Date.parse(start))
      throw Error('Check the proposed times. Each slot needs a start and end with a time zone.');
    const label=stamp.formatRange(new Date(start),new Date(end))+' (Europe/Berlin)';
    return {start,end,label};
  });
}

function draftRevision(m,account) {
  const {attachments=[],...fields}=m.mail;
  return hash([m.thread.id,m.name,m.version,account,m.shown,fields,attachments.map(a=>[a.name,chronos.digest(a.data)])]);
}

function proof(m,account,slot,overlaps) {
  return hash([draftRevision(m,account),slot,overlaps]);
}

export async function previewTimes(m,account,calendar=chronos) {
  if(!calendar.enabled()) throw Error('Connect Chronos before choosing a time.');
  const options=meetingOptions(m.shown);
  if(m.info.mail?.pendingDelivery && !m.info.mail?.booking) throw Error('Check Sent before scheduling a new meeting.');
  return Promise.all(options.map(async slot=>{
    const events=await calendar.events({from:slot.start,to:slot.end,max:100,availability:true});
    const overlaps=events.map(e=>[e.chronosId,e.title,e.start,e.end,e.tentative]);
    return {...slot,key:proof(m,account,slot,overlaps),past:Date.parse(slot.start)<=Date.now(),
      warnings:events.map(e=>(e.tentative?'Tentative overlap with ':'Overlaps ')+e.title),
      body:m.shown.body.replaceAll('{{slot}}',slot.label)};
  }));
}

export async function chooseTime(m,key,account,{calendar=chronos,save=patch=>store.setMailInfo(m.thread.id,m.name,patch),checkOnly=false}={}) {
  const prior=m.info.mail?.booking;
  if(!prior && !m.shown.slots && !m.shown.body.includes('{{slot}}')) {
    if(key)throw Error('This draft no longer offers meeting times.');
    return;
  }
  let booking=prior;
  if(!booking) {
    if(!key)throw Error('Review the reply and choose one time before sending.');
    const choice=(await previewTimes(m,account,calendar)).find(o=>o.key===key);
    if(!choice || choice.past)throw Error('The reply, time or calendar changed. Review the options again.');
    const {start,end,label}=choice;
    booking={start,end,label,key,version:m.version,account,revision:draftRevision(m,account)};
    // Save the selected alternative before contacting Chronos. A dropped
    // response must never enable a different slot on the same reply.
    if(!save({booking}))throw Error('Could not save your selection.');
  }
  if(booking.version!==m.version || booking.account!==account || key!==booking.key || booking.revision!==draftRevision(m,account))
    throw Error('A time was already selected. Check the original reply and account.');
  const {start,end,label}=booking;
  if(!booking.id) {
    // All choices for this draft share one identity. Chronos rejects a
    // different payload even if two devices saw the same original offer.
    const request={requestId:hash(['schedule',m.thread.id,m.name]),origin:'Hestia scheduling reply',
      op:'create',changes:{title:m.shown.subject,start,end,kind:'commitment'}};

    try {
      const result=await calendar.mutate(request);
      if(!result.id || result.conflict)throw Error();
      booking={...booking,id:result.id,queued:!!result.queued};
      if(!save({booking}))throw Error();
    } catch {throw Error('Booking unconfirmed. No reply sent. Check Chronos or retry the same choice.');}
  }
  if(!checkOnly) {
    const events=await calendar.events({from:start,to:end,max:100,availability:true});
    if(Date.parse(start)<=Date.now() || !events.some(e=>e.chronosId===booking.id && !e.tentative &&
      Date.parse(e.start)===Date.parse(start) && Date.parse(e.end)===Date.parse(end)))
      throw Error('The chosen appointment could not be verified. No reply sent.');
  }
  m.mail.body=m.mail.body.replaceAll('{{slot}}',label);
  delete m.mail.slots;
  return booking;
}
