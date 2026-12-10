// Queue decisions live with thread metadata so normal persistence and handover
// carry the waiting work, the frozen batch and the builder's conversation together.
import { randomUUID } from 'node:crypto';
import * as store from './store.js';
import * as repos from './repos.js';
import { git } from './git.js';

const queues = () => store.listThreads().filter(t => t.kind === 'build-queue');
const queueFor = repo => queues().find(q => q.queueRepo === repo.toLowerCase());
const note = (id, text) => {
  if (store.getThread(id)) store.appendMessage(id, { role:'user', event:true, auto:true, text });
};
export const enabled = (repo, config) => (config?.batchRepos ?? ['fburgerdev/project-atlas'])
  .some(name => name.toLowerCase() === repo?.toLowerCase());

// Planning needs the current files without owning a worktree or creating a branch.
export async function inspect(repo,file='') {
  const {dir,base}=await repos.ensure(repo);
  const ref='origin/'+base;
  if(!file) return (await git(dir,['ls-tree','-r','--name-only',ref])).slice(0,60000);
  return (await git(dir,['show',ref+':'+file])).slice(0,120000);
}

export function enqueue(source, repo, title, brief) {
  if (!title.trim() || !brief.trim()) throw Error('Give the item a title and the complete agreed implementation brief.');
  let q = queueFor(repo);
  if (!q) {
    q = store.createThread({ title:repo+' build queue', kind:'build-queue' });
    q = store.updateThread(q.id, { hidden:true, queueRepo:repo.toLowerCase(), waitingItems:[] });
  }
  const approval = source.id+'/'+source.lastUserAt;
  const previous = [...q.waitingItems,...(q.activeBatch?.items || [])].find(i => i.approval === approval && i.title === title);
  if (previous) return previous.id;
  const item = { id:randomUUID(), approval, source:source.id, title, brief };
  store.updateThread(q.id, {waitingItems:[...q.waitingItems,item]});
  return item.id;
}

export function status(repo) {
  const q = queueFor(repo);
  return {waiting:(q?.waitingItems || []).map(({id,title}) => ({id,title})),
    builder:q?.activeBatch?.builder, active:q?.activeBatch?.items.map(i=>i.title) || []};
}

export function moveUp(repo,id) {
  const q=queueFor(repo);
  const items=[...(q?.waitingItems || [])];
  const i=items.findIndex(item=>item.id===id);
  if(i<1) throw Error('This item is no longer movable.');
  [items[i-1],items[i]]=[items[i],items[i-1]];
  store.updateThread(q.id,{waitingItems:items});
}

export async function deferItem(builderId,itemId,reason) {
  const builder=store.getThread(builderId);
  const q=store.getThread(builder?.batchQueue);
  const batch=q?.activeBatch;
  if(batch?.builder!==builderId || !reason.trim() || builder.batchHead) throw Error('Only the active builder can defer an unfinished item with a reason.');
  const item=batch.items.find(i=>i.id===itemId);
  if(!item || batch.items.length===1) throw Error('Keep at least one item in this batch. If the last item is blocked, report it in this thread.');
  store.updateThread(q.id,{activeBatch:{...batch,items:batch.items.filter(i=>i.id!==itemId)},waitingItems:[item,...q.waitingItems]});
  note(item.source,'[Deferred '+item.title+' to the next batch: '+reason+']');
  return 'Deferred '+item.title+'. Finish the remaining items in their original order.';
}

export function pump(send) {
  for(let q of queues()) {
    if(q.activeBatch) {
      const builder=store.getThread(q.activeBatch.builder);
      if (!builder?.repoMerged || builder.repoBranch) {
        if(builder && !builder.messageCount) dispatch(q,builder,send);
        continue;
      }
      for(const [index,item] of q.activeBatch.items.entries()) {
        const commit=builder.batchCommits?.[index]?.slice(0,7);
        note(item.source,'[Merged '+item.title+(commit?' ('+commit+')':'')+' into '+builder.repoMain+' with '+builder.title+'.]');
      }
      q=store.updateThread(q.id,{activeBatch:null});
    }
    if(!q.waitingItems.length) continue;
    const builder=store.createThread({title:'Build '+q.queueRepo.split('/').pop()+' · '+q.waitingItems[0].title,kind:'batch-builder'});
    store.updateThread(builder.id,{repo:q.queueRepo,repoSet:true,batchQueue:q.id});
    q=store.updateThread(q.id,{activeBatch:{builder:builder.id,items:q.waitingItems},waitingItems:[]});
    dispatch(q,builder,send);
  }
}

function dispatch(q,builder,send) {
  const items=q.activeBatch.items;
  const brief=items.map((item,i)=>`${i+1}. ${item.title} (item ${item.id})\n${item.brief}`).join('\n\n');
  send(builder.id,`Build this fixed batch in ${q.queueRepo}. Work through the items in order in ONE branch. Make a separate commit per item. Run focused tests as needed. Do not start a stack, push, or merge. Call finish_build_batch with one commit hash per item in order once the entire batch is ready. If anything blocks completion, explain it here and keep the branch for resumption.\n\n${brief}`,{auto:true});
  for(const item of items) note(item.source,'[Building '+item.title+' in '+builder.title+'.]');
}

export async function finish(id, commits) {
  const b=store.getThread(id), batch=store.getThread(b?.batchQueue)?.activeBatch;
  if(batch?.builder!==id || !b.repoBranch || !repos.holds(b.repo,id)) throw Error('Open the active builder branch first.');
  if(commits.length!==batch.items.length || new Set(commits).size!==commits.length || commits.some(c=>!/^[0-9a-f]{40}$/i.test(c))) throw Error('Supply one distinct full commit hash per item, in order.');
  const dir=repos.dirFor(id,b.repo);
  const history=(await git(dir,['rev-list','--reverse','--first-parent',`origin/${b.repoMain}..${b.repoBranch}`])).trim().split(/\s+/);
  let previous=-1;
  for(const commit of commits) {
    const index=history.indexOf(commit);
    if(index<=previous) throw Error('The commits must be on the batch branch in item order.');
    previous=index;
  }
  if(history.at(-1)!==commits.at(-1) || (await git(dir,['status','--porcelain'])).trim()) throw Error('Commit all remaining changes before finishing.');
  store.updateThread(id,{batchHead:commits.at(-1),batchCommits:commits});
  return 'Batch complete. End this turn so Hestia pushes the combined branch for testing.';
}
