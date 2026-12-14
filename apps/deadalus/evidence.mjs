import {createHash} from 'node:crypto';
import {atomicText} from '../record-files.mjs';

const key=value=>createHash('sha256').update(value).digest('hex');
const berlin=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'});

// Keep attributable examples outside the mutable working link. Removing
// the draft in Hestia must not silently erase the evidence for an iteration.
export async function collectVersions(root,artifact,feedback) {
  const versions=artifact.versions;
  if (!versions?.length) return;
  const type=/^(?:message|mail|email)\.md$/i.test(artifact.name)?'Writing Mails':'Documents';
  const date=berlin.format(versions[0].ts);
  const target=type+'/'+date+' '+key(artifact.id).slice(0,20)+'/';
  for (const v of versions) {
    if(!Number.isSafeInteger(v.v) || v.v<1) throw Error('Invalid artifact revision');
    const page=['# '+artifact.name+' · revision '+v.v,'Author '+v.author,
      new Date(v.ts).toISOString(),v.excerpt?'Excerpt only':'',v.text || '(Text unavailable)'];
    await atomicText(root,target+'Version '+v.v+'.md',page.filter(Boolean).join('\n\n')+'\n');
  }
  const lines=versions.map((v,i)=>'- ['+(i===0?'Original':i===versions.length-1?'Latest':'Intermediate')+
    ' · '+v.v+'](Version%20'+v.v+'.md)');
  const text=['# '+artifact.title,'Source [[Threads/'+artifact.threadId+']]',
    'Use the original and latest versions first. Inspect intermediate revisions for context. A decision against sending can concern the proposal itself.',
    lines.join('\n'),'## Feedback',...feedback];
  await atomicText(root,target+'Context.md',text.join('\n\n')+'\n');
}

// A later click revises the same proposal. Keep examples independently of
// the mutable conversation and never infer approval from a missing response.
export function decisionExample(record) {
  if (record.source!=='hestia' || record.kind!=='turn' || !record.threadId || !record.id) return;
  const {threadId,ts,decision,confirmation,replyTo}=record;
  if (record.author==='system' && record.automated && decision && Number.isSafeInteger(decision.revision) &&
      ['unanswered','answered','superseded'].includes(decision.status) && decision.question && record.text) {
    return {key:key(record.id),threadId,ts,topic:'Athena',question:decision.question,
      advice:record.text,answer:decision.answer,status:decision.status,result:decision.result};
  }
  if (record.author==='user' && !record.automated && confirmation?.line && replyTo?.author==='assistant' &&
      replyTo.id && replyTo.text && ['', 'yes','no'].includes(confirmation.answer)) {
    const {group,line,answer}=confirmation;
    return {key:key(JSON.stringify([threadId,replyTo.id,group,line])),threadId,ts,topic:'Hestia',question:line,
      advice:replyTo.text,answer,status:answer?'answered':'withdrawn'};
  }
}

export async function collectDecision(root,examples,record) {
  const example=decisionExample(record);
  if (!example || examples[example.key]?.ts>example.ts) return;
  const first=examples[example.key];
  const date=berlin.format(example.ts);
  const target=first?.target || 'Decisions/'+date+' '+example.key+'.md';
  if(!/^Decisions\/\d{4}-\d{2}-\d{2} [0-9a-f]{64}\.md$/.test(target)) throw Error('Invalid decision path');
  const body=['# '+example.topic+' decision',example.question,'## Recommendation shown',example.advice,
    '## Response',example.status,example.answer,example.result && 'Athena result · '+example.result].filter(Boolean).join('\n\n');
  await atomicText(root,target,body+'\n');
  examples[example.key]={target,ts:example.ts,status:example.status,topic:example.topic,result:example.result};
}
