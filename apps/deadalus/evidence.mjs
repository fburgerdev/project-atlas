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
