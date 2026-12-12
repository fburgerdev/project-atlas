import { createHash } from 'node:crypto';
import { CommandError, editTree } from './tree.mjs';
import { eligible } from './echo-client.mjs';
import { mergeGtdImport } from './gtd-graph.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const requireInput = (ok, message) => { if (!ok) throw new CommandError(message); };

// Boundaries, evidence, questions and commands share the tree's atomic replacement.
// The revision is checked again after every asynchronous model call.
export function gtdOwner({ trees, boundary, importGraph, changes, assess, context, pollHermes }) {
  const read = () => trees.read('gtd');
  let initializing, running;
  async function initialize() {
    if (read().echo) return;
    const cursor = await boundary();
    if (typeof cursor !== 'string' || !cursor) throw Error('Missing published Echo boundary');
    const { nodes } = await importGraph(cursor);
    trees.transaction('gtd', (tree, definition) => {
      if (tree.echo) return;
      tree.nodes = mergeGtdImport(tree.nodes, nodes, definition);
      tree.echo = { boundary: cursor, cursor, evidence: {}, requests: {}, actions: {} };
      return {};
    });
  }
  const ready = () => initializing ??= initialize().finally(() => { initializing = undefined; });
  async function consume(record, cursor) {
    const key = digest([record.source, record.id, record.version]);
    while (true) {
      const snapshot = read();
      if (snapshot.echo.evidence[key]) return;
      const answerId = record.kind === 'clarification-answer' ? record.clarificationId : undefined;
      const request = answerId && snapshot.echo.requests[answerId];
      if (answerId && !request) return;
      if (request?.rowId && !snapshot.nodes.some(n => n.id === request.rowId && n.state === 'waiting')) return;
      const data = { record, nodes: snapshot.nodes.map(({details,...node}) =>
        ({...node, ...(details && {details:details.text !== undefined ? {path:details.path} : details})})), instructions: snapshot.definition.instructions,
        types: snapshot.definition.types, request, prior: Object.values(snapshot.echo.evidence).filter(e =>
          e.source === record.source && e.id === record.id) };
      let decision = await assess(data);
      if (decision?.outcome === 'context' || decision?.outcome === 'clarify') {
        const query = decision.query || record.project || record.subject || record.text?.slice(0,120) || record.id;
        decision = await assess({ ...data, context: await context(record, query) });
      }
      if (!['apply','clarify','keep'].includes(decision?.outcome) || !decision.reason?.trim())
        throw Error('Invalid GTD evidence decision');
      const commands = decision.commands || [];
      if (!Array.isArray(commands) || (decision.outcome === 'apply' && !commands.length))
        throw Error('Invalid GTD commands');
      // A contact can supply evidence of delivery, but cannot authorize
      // arbitrary edits to Florian's tree. Ask him about any proposed work.
      if ((record.author ?? record.role) === 'contact' && decision.outcome === 'apply' &&
          commands.some(command => command.op !== 'transition' || command.state !== 'resolved' ||
            !snapshot.nodes.some(n => n.id === command.id && n.type === 'waiting-for' &&
              n.state === 'waiting' && !n.details?.trigger && !n.details?.fields?.trigger))) {
        decision = {outcome:'clarify',question:'Should I update your tree for this message from ' +
          (record.sender || record.title || 'a contact') + '? ' + record.text.slice(0,240),
          reason:'The proposed change needs your confirmation.'};
      }
      if (request?.rowId && decision.outcome === 'apply' && (commands.length !== 1 ||
          commands[0].op !== 'transition' || commands[0].id !== request.rowId || commands[0].state !== 'resolved'))
        throw Error('Waiting answer must address its own row');
      if (decision.outcome === 'clarify' && !decision.question?.trim()) throw Error('Missing GTD question');
      if (trees.transaction('gtd', (tree, definition) => {
        if (tree.revision !== snapshot.revision) return;
        const affected = [];
        for (const [id, q] of Object.entries(tree.echo.requests)) {
          if (id === answerId || (q.source === record.source && q.sourceId === record.id)) delete tree.echo.requests[id];
        }
        if (decision.outcome === 'apply') {
          for (const command of commands) {
            const type = command.op === 'add' ? command.type : tree.nodes.find(n => n.id === command.id)?.type;
            if (type === 'calendar') throw Error('Calendar changes belong to Chronos');
            const id = editTree(tree.nodes, definition, command);
            affected.push(id);
            if (command.op === 'add' && command.type === 'waiting-for') {
              const { person, waitingOn, chaseBy, trigger } = command;
              tree.nodes.find(n => n.id === id).details = { person, waitingOn, chaseBy, trigger };
            }
          }
        }
        if (decision.outcome === 'clarify') tree.echo.requests[key] = { id:key, question:decision.question,
          reason:decision.reason, source:record.source, sourceId:record.id, commands, record,
          ...(request?.rowId && {rowId:request.rowId}) };
        tree.echo.evidence[key] = { source:record.source, id:record.id, version:record.version, cursor,
          outcome:decision.outcome, reason:decision.reason, affected, record };
        return {};
      })) return;
    }
  }
  async function reconcile() {
    await ready();
    while (true) {
      const { cursor, pending } = read().echo;
      const page = await changes(cursor,pending);
      if (typeof page.cursor !== 'string' || !page.cursor || !Array.isArray(page.records)) throw Error('Invalid Echo changes');
      if (page.cursor === cursor) {
        if (page.records.length) throw Error('Echo cursor did not advance');
        return;
      }
      if (pending && pending.to !== page.cursor) throw Error('Echo target changed during pagination');
      const visited = pending?.visited || [];
      if (page.nextCursor != null && (!['number','string'].includes(typeof page.nextCursor) ||
        String(page.nextCursor) === '' || visited.includes(String(page.nextCursor)))) throw Error('Invalid Echo continuation');
      if (!pending) trees.transaction('gtd', tree => {
        tree.echo.pending = {to:page.cursor,audience:page.audience,visited:[]};
        return {};
      });
      for (const record of page.records) if (eligible(record)) await consume(record, page.cursor);
      trees.transaction('gtd', tree => {
        if (page.nextCursor != null) tree.echo.pending = {to:page.cursor,audience:page.audience,nextCursor:page.nextCursor,
          visited:[...visited,String(page.nextCursor)]};
        else {
          tree.echo.cursor = page.cursor;
          delete tree.echo.pending;
        }
        return {};
      });
      if (page.nextCursor == null) return;
    }
  }
  async function checkSources() {
    await ready();
    const results = await Promise.allSettled([reconcile(), pollHermes?.()]);
    const checks = results.map((result,index)=>({name:index===0?'Echo':'Hermes',
      status:result.status==='fulfilled'?'Last check succeeded':'Check failed'}));
    const failure = results.find(result=>result.status==='rejected');
    if (failure) throw Object.assign(new Error(failure.reason.message,{cause:failure.reason}),{checks});
    return checks;
  }
  const round = () => running ??= checkSources().finally(() => { running = undefined; });
  function actions() {
    const { nodes } = read();
    return { actions:nodes.filter(n => n.type === 'next-action' && n.state === 'active').map(n => ({
      id:n.id, text:n.title, show:n.title, project:nodes.find(p => p.id === n.parent)?.title || ''
    })) };
  }
  function act(op, input) {
    requireInput(typeof input?.threadId === 'string' && input.threadId.trim(), 'Missing thread identity');
    const key = digest([op,input.threadId,input.operationId || input.id]);
    const fingerprint = digest([input.id,input.project,input.text]);
    const previous = read().echo.actions[key];
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new CommandError('Operation already used with different input',409);
      return {id:previous.id, revision:previous.revision};
    }
    return trees.transaction('gtd', (tree, definition) => {
      let id = input.id;
      if (op === 'wake') {
        const node = tree.nodes.find(n => n.id === id && n.type === 'next-action');
        if (node?.state !== 'active') throw new CommandError('Action is no longer available',409);
        editTree(tree.nodes,definition,{op:'transition',id,state:'done'});
      } else {
        const parents = tree.nodes.filter(n => ['area','project'].includes(n.type) && n.title === input.project);
        if (parents.length > 1) throw new CommandError('Ambiguous project',409);
        id = editTree(tree.nodes,definition,{op:'add',type:'next-action',title:input.text,parent:parents[0]?.id ?? null});
      }
      tree.echo.actions[key] = { id, fingerprint, revision:tree.revision+1 };
      return { id };
    });
  }
  function work() {
    const tree = read();
    return {requests:Object.values(tree.echo.requests).filter(q=>!q.rowId || tree.nodes.some(n=>n.id===q.rowId && n.state==='waiting'))
      .map(({id,question,reason})=>({id,question,reason})),resolutions:[]};
  }
  function evidenceChildren(parent) {
    const tree = read();
    const evidence = tree.echo?.evidence || {};
    if (parent === 'evidence') {
      const outcomes = {apply:'Applied', keep:'No change', clarify:'Asked for clarification'};
      const titles = new Map(tree.nodes.map(node => [node.id, node.title]));
      return Object.entries(evidence).reverse().map(([id, decision]) => {
        const first = titles.get(decision.affected?.[0]);
        const title = [decision.source, outcomes[decision.outcome] ?? decision.outcome, first].filter(Boolean).join(' · ');
        return { id:'evidence/'+id, title, hasChildren:true };
      });
    }
    const entry = evidence[parent.slice('evidence/'.length)];
    if (!entry) return [];
    const children = [{id:parent+'/reason',title:entry.reason,hasChildren:false}];
    const affected = new Set(entry.affected);
    for (const node of tree.nodes) {
      if (!affected.delete(node.id)) continue;
      children.push({id:parent+'/node/'+node.id, title:'Now · '+node.title+' ('+node.type+', '+node.state+')', hasChildren:false});
    }
    if (affected.size) children.push({id:parent+'/missing',title:'Items no longer in the tree · '+affected.size,hasChildren:false});
    return children;
  }
  return { ready, round, actions, act, work, evidenceChildren };
}
