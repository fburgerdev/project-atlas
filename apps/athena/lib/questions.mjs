import {projectTitle} from './project-request.mjs';

// A request for an explanation is addressed to the conversation partner.
// Never let the assistant's previous proposal supply the missing instruction.
export function conversational(record) {
  if(record?.source!=='hestia' || record.kind!=='turn' || record.confirmation || record.attachments?.length) return false;
  const line=record.text?.trim().toLowerCase().replace(/['’]/g,'').replace(/[.!?…]+$/,'').replace(/\s+/g,' ');
  return /^(?:i (?:still )?(?:dont|do not) (?:understand|get)(?: (?:this|that|it|(?:whats|what is) (?:happening|going on)(?: here)?))?|(?:whats|what is) (?:happening|going on)(?: here)?|what do you mean(?: by (?:this|that))?|(?:please )?(?:explain|clarify)(?: (?:this|that))?|ich verstehe (?:das )?nicht|was meinst du(?: damit)?|was ist (?:hier )?los|huh)$/.test(line);
}

const clean=s=>typeof s==='string'?s.replace(/\s+/g,' ').trim().slice(0,160):'';
const quote=s=>'“'+clean(s)+'”';
function describe(command,nodes) {
  const title=id=>nodes.find(n=>n.id===id)?.title;
  const current=title(command?.id);
  if(command?.op==='add' && clean(command.title)) {
    const parent=title(command.parent);
    return 'add '+quote(command.title)+(parent?' under '+quote(parent):'');
  }
  if(!current) return;
  if(command.op==='due') {
    if(command.day===null) return 'clear the deadline for '+quote(current);
    if(/^\d{4}-\d{2}-\d{2}$/.test(command.day)) return 'set the deadline for '+quote(current)+' to '+command.day;
  }
  if(command.op==='transition' && clean(command.state))return 'mark '+quote(current)+' as '+clean(command.state);
  if(command.op==='rename' && clean(command.title))return 'rename '+quote(current)+' to '+quote(command.title);
  if(command.op==='move' && title(command.parent))return 'move '+quote(current)+' under '+quote(title(command.parent));
  if(command.op==='remove')return 'remove '+quote(current);
}

export function proposal(commands,nodes) {
  if(!Array.isArray(commands) || !commands.length || commands.length>4) return;
  const parts=commands.map(command=>describe(command,nodes));
  if(parts.every(Boolean)) return parts.join(', then ');
}

// A rejected command is a processing failure. Ask only if we can show a
// concrete decision. Preserve any previous question with its original subject.
export function failedQuestion(record,request,commands,nodes) {
  if(request?.question) return {outcome:'clarify',question:request.question,
    reason:'The update failed. Nothing changed. '+(request.reason || ''),commands:request.commands || []};
  const title=record?.source==='hestia' && projectTitle(record.text);
  const proposed=title ? 'create the project '+quote(title) : proposal(commands,nodes);
  if(!proposed || conversational(record)) return {outcome:'keep',reason:'No valid tree edit. Nothing changed.'};
  return {outcome:'clarify',question:'Should I '+proposed+' or leave things as they are?',
    reason:'The update failed. Nothing changed.'+(clean(record?.title)?' From '+quote(record.title)+'.':'')};
}

export function presentQuestion(q,nodes) {
  if(q.rowId || q.firstActionFor) return q;
  if(conversational(q.record)) return;
  if(/^What should change in Athena for “/.test(q.question)) {
    const fixed=failedQuestion(q.record,null,q.commands,nodes);
    return fixed.question ? {...q,question:fixed.question,reason:fixed.reason}:undefined;
  }
  const proposed=proposal(q.commands,nodes);
  if(!proposed) return q;
  return {...q,reason:[q.reason,'Proposed change: '+proposed+'.'].filter(Boolean).join(' ')};
}
