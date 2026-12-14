// The same workflow revision covers cards and the work delegated from them.
// A clarification changes the responsible person without creating another task.
import {validDate} from '../../chronos/lib/model.mjs';
import {CommandError} from './tree.mjs';
import {createHash} from 'node:crypto';

export function delegate(trees,workflow,input) {
  const {op,id,from,to,text,request,revision,card}=input;
  const valid=s=>typeof s==='string' && /^[a-z0-9_-]{1,80}$/.test(s);
  if(!valid(request) || !valid(from) || typeof text!=='string' || !text.trim() || text.length>2200)
    throw new CommandError('Invalid handoff');
  const hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
  let result;
  trees.transaction(workflow,tree=>{
    const tasks=tree.delegations ??= [];
    for(const task of tasks) {
      const prior=task.history.find(h=>h.request===request);
      if(!prior) continue;
      if(prior.hash!==hash) throw new CommandError('Changed request',409);
      result=task;
      return;
    }
    if(op==='delegate' || op==='reminder') {
      if(!valid(to) || (op==='reminder' ? (to!==from || !input.date) : to===from) ||
          (input.date!==undefined && (typeof input.date!=='string' || !validDate(input.date))) || (card && !tree.nodes.some(n=>n.id===card)))
        throw new CommandError('Check assignment');
      result={id:request,from,to,card,date:input.date,owner:to,state:'assigned',history:[]};
      tasks.push(result);
    } else {
      result=tasks.find(t=>t.id===id);
      if(!result || result.owner!==from || result.history.length!==revision || result.state==='done')
        throw new CommandError('Assignment changed',409);
      if(op==='clarify' && from===result.to && from!==result.from) {
        result.owner=result.from;
        result.state='question';
      } else if(op==='answer' && result.state==='question' && from===result.from) {
        result.owner=result.to;
        result.state='assigned';
      } else if(op==='complete' && from===result.to) {
        result.state='done';
      } else throw new CommandError('Invalid assignment change',409);
    }
    result.history.push({op,from,text,request,hash,at:Date.now()});
    return {id:result.id};
  });
  return result;
}
