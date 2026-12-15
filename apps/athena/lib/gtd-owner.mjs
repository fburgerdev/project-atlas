import { conversational, failedQuestion, presentQuestion, proposal } from './questions.mjs';
import { createHash } from 'node:crypto';
import { migrateCauses } from './causes.mjs';
import { CommandError, editTree } from './tree.mjs';
import { clarificationKey, dismissalId } from '../../clarification-key.mjs';
import { eligible } from './echo-client.mjs';
import { organizeImportedWaits } from './gtd-review.mjs';
import { mergeGtdImport } from './gtd-graph.mjs';
import { askFirstAction, maintainProjects } from './gtd-projects.mjs';
import { projectTitle } from './project-request.mjs';
import { replyContextFor } from '../../hermes/lib/classify.mjs';
import { currentWait, eligibleDelivery, reviewedDelivery } from './hermes-waiting.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const requireInput = (ok, message) => { if (!ok) throw new CommandError(message); };
const fold = value => String(value || '').trim().toLowerCase().replace(/\s+/g,' ');
const contact = record => (record.author ?? record.role) === 'contact';
const privateChat = record => record.source === 'whatsapp' && replyContextFor(record) !== 'professional';
const turn = record => record?.source === 'hestia' && record.kind === 'turn' && record.author === 'user';
const codingTurn = record => turn(record) && record.codingThread === true;
const standalone = record => turn(record) && !record.codingThread && !record.artifactThread &&
  !record.confirmation && !record.attachments?.length && typeof record.threadId === 'string' &&
  /^[\w-]+$/.test(record.threadId) && typeof record.id === 'string' &&
  /^hestia:[\w-]+:[\w-]+$/.test(record.id) && !record.id.endsWith(':note') &&
  record.id.startsWith('hestia:'+record.threadId+':');
const priorFor = (tree, record) => Object.values(tree.echo.evidence).filter(e =>
  e.source === record.source && e.id === record.id);
const keep = reason => ({outcome:'keep',reason});

// Keep upstream payloads, paths, account names and model output off the dashboard.
function checkHelp(error) {
  const message = error?.message || '';
  if (/Claude failed/.test(message)) return 'Check the Claude Code sign-in on the Athena device.';
  if (/Codex invocation failed|ChatGPT failed/.test(message)) return 'Check the Codex CLI and sign-in on the Athena device.';
  if (/echo\/(revision|diff)/i.test(message)) return 'Check the Echo publisher in Atlas.';
  if (/Hermes waiting returned HTTP (401|403)/.test(message)) return 'Hermes denied access. Check the owner and local service credentials.';
  if (/Hermes waiting returned HTTP/.test(message)) return 'Hermes could not serve the inbox or waiting requests.';
  if (/Evidence service returned HTTP|Original message|Original Gmail|Missing message|Missing evidence/.test(message))
    return 'Cannot verify the original message or context. Check the provider and account access.';
  if (/Hermes feed cursors|Hermes publication|Hermes account changed/.test(message)) return 'Check the Hermes feed identity and cursors.';
  if (/Invalid Hermes request|Invalid Hermes waiting/.test(message)) return 'Check open requests in Hermes.';
  if (/assessment|Invalid completed action/.test(message) || error instanceof SyntaxError) return 'Invalid review response. Athena will retry.';
  if (/fetch failed|timed out/i.test(message)) return 'Check the service address and device connection.';
  return 'Check the Athena service log on its device.';
}

function resolvesWait(nodes, command) {
  return command?.op === 'transition' && command.state === 'resolved' &&
    nodes.some(n => n.id === command.id && n.type === 'waiting-for' &&
      n.state === 'waiting' && !n.details?.trigger && !n.details?.fields?.trigger);
}

function applyCommands(tree, definition, commands, record, request) {
  const affected = [];
  let newProject;
  for (const raw of commands) {
    requireInput(raw && typeof raw === 'object', 'Invalid tree command');
    const command = {...raw};
    if (command.op === 'due') requireInput(turn(record) || record.source === 'hestia' &&
      record.kind === 'clarification-answer', 'Only a Hestia instruction can correct a deadline');
    if (command.op === 'transition' && command.state === 'resolved' && tree.waitReopenedAt?.[command.id]) {
      requireInput(record.ts > tree.waitReopenedAt[command.id],'Evidence predates the manual correction');
    }
    if (request?.mailRequest) requireInput(commands.length===1 && command.op==='add' &&
      command.type==='next-action', 'A mail clarification can only add the requested action');
    if (request?.rowId) requireInput(commands.length === 1 && command.id === request.rowId &&
      resolvesWait(tree.nodes, command), 'Answer must address its own wait');
    if (command.parent === '$project') {
      requireInput(newProject, 'Missing new project');
      command.parent = newProject;
    }
    if (command.op === 'add' && command.type === 'waiting-for' && command.person && command.waitingOn &&
      tree.nodes.some(n => n.type === 'waiting-for' && n.state === 'waiting' &&
        fold(n.details?.person) === fold(command.person) && fold(n.details?.waitingOn) === fold(command.waitingOn))) continue;
    const id = editTree(tree.nodes, definition, command);
    affected.push(id);
    if (request?.mailRequest) {
      const due=request.commands?.[0]?.due;
      tree.nodes.find(n=>n.id===id).details={mailRequest:request.mailRequest,...(due && {due})};
      if (Object.hasOwn(command,'due')) editTree(tree.nodes,definition,{op:'due',id,day:command.due});
      tree.hermes.requests[request.mailRequest]={outcome:'task',id};
    }
    if (command.op === 'add' && command.type === 'project') {
      newProject = id;
      askFirstAction(tree, id, record);
    }
    if (command.op === 'add' && command.type === 'waiting-for') {
      const { person, waitingOn, chaseBy, trigger } = command;
      tree.nodes.find(n => n.id === id).details = { person, waitingOn, chaseBy, trigger };
    }
  }
  return affected;
}

// Boundaries, evidence, questions and commands share the tree's atomic replacement.
// The revision is checked again after every asynchronous model call.
export function gtdOwner({ trees, boundary, importGraph, changes, assess, context, pollHermes, stop }) {
  const read = () => trees.read('gtd');
  let initializing, running;
  async function initialize() {
    const current = read();
    if (current.echo) {
      trees.transaction('gtd', (tree, definition) => {
        const migrated = migrateCauses(tree);
        if (organizeImportedWaits(tree, definition) || maintainProjects(tree, definition) || migrated) return {};
      });
      return;
    }
    const cursor = current.importBoundary ?? await boundary();
    if (typeof cursor !== 'string' || !cursor) throw Error('Missing published Echo boundary');
    // Keep the first known boundary if Mnemo is unavailable during cold start.
    // Later instructions must still be reviewed when the import eventually runs.
    if (!current.importBoundary) trees.transaction('gtd', tree => {
      tree.importBoundary = cursor;
      return {};
    });
    const { nodes } = await importGraph(cursor);
    trees.transaction('gtd', (tree, definition) => {
      if (tree.echo) return;
      tree.nodes = mergeGtdImport(tree.nodes, nodes, definition);
      migrateCauses(tree);
      tree.echo = { boundary: cursor, cursor, evidence: {}, requests: {}, actions: {} };
      organizeImportedWaits(tree, definition);
      delete tree.importBoundary;
      return {};
    });
  }
  const ready = () => initializing ??= initialize().catch(error => { initializing = undefined; throw error; });

  // One saved turn authorizes one creation. Compare the same identity in both
  // directions, including after Hestia lost a response or the project was removed.
  function createProject(record, title, cursor) {
    const key = digest([record.source, record.id, record.version]);
    const decision = trees.transaction('gtd', (tree, definition) => {
      if (priorFor(tree, record).length) return;
      const id = editTree(tree.nodes, definition, { op:'add', type:'project', title });
      askFirstAction(tree, id, record);
      tree.echo.evidence[key] = { source:record.source, id:record.id, version:record.version, cursor,
        outcome:'apply', reason:'Explicit project request', affected:[id], record };
      return {id};
    });
    const current = read();
    const previous = priorFor(current, record).at(-1);
    const node = current.nodes.find(n => n.type === 'project' && previous?.affected?.includes(n.id));
    if (!node || previous.record?.text !== record.text) throw new CommandError('Instruction has already been processed', 409);
    return {id:node.id, title:node.title, state:node.state, revision:current.revision, replayed:!decision};
  }

  async function instruct(input) {
    requireInput(input?.source === 'hestia' && Number.isSafeInteger(input.ts) &&
      eligible({...input,version:'direct'}), 'Expected a saved Hestia user turn');
    const {id, threadId, source, kind, author, text, ts} = input;
    const record = {id, threadId, source, kind, author, text, ts, version:'direct'};
    if (kind === 'clarification-answer') {
      const { choice, clarificationId, clarificationSource } = input;
      requireInput(typeof threadId === 'string' && /^[\w-]+$/.test(threadId) &&
        id === 'hestia:'+threadId+':answer' && ['text','keep'].includes(choice), 'Invalid first action answer');
      Object.assign(record, { choice, clarificationId, clarificationSource });
      await ready();
      const before = read();
      const replayed = priorFor(before, record).length > 0;
      if (!replayed) {
        if (!before.echo.requests[clarificationId]?.firstActionFor)
          throw new CommandError('This first action request is no longer pending',409);
        await consume(record, null);
      }
      const current = read();
      const decision = priorFor(current, record).at(-1);
      const project = current.nodes.find(n => n.id === decision?.firstActionFor && n.type === 'project');
      if (!project || decision.record?.text !== text || decision.record?.choice !== choice ||
          decision.record?.clarificationId !== clarificationId || decision.outcome === 'clarify')
        throw new CommandError('First action answer has changed or expired',409);
      return {id:project.id, title:project.title, state:project.state, revision:current.revision, replayed};
    }
    const title = projectTitle(input.text);
    requireInput(standalone(input) && title, 'Expected a standalone project instruction');
    await ready();
    return createProject(record, title, null);
  }

  async function decide(data) {
    const {record, nodes, request} = data;
    const restricted = privateChat(record);
    if (codingTurn(record)) return keep('Coding thread instruction');
    if (conversational(record)) return keep('Explanation requested in conversation');
    if (restricted && (!contact(record) || !nodes.some(n => n.type === 'waiting-for' && n.state === 'waiting')))
      return keep('No matching wait to check');
    if (request?.mailRequest && record.choice==='keep') return keep('User declined the proposed task');
    if (request?.rowId && record.choice === 'keep') return keep('User chose to keep waiting');
    if (request?.rowId && record.choice === 'fulfilled') return {
      outcome:'apply', reason:'User confirmed delivery for this wait',
      commands:[{op:'transition',id:request.rowId,state:'resolved'}],
    };
    if (request?.firstActionFor && record.kind === 'clarification-answer') {
      if (record.choice === 'keep') return keep('Leave project paused');
      requireInput(record.choice === 'text', 'Expected the first action or a decision to leave paused');
      return {outcome:'apply', reason:'First action supplied in Hestia',
        commands:[{op:'add', type:'next-action', title:record.text, parent:request.firstActionFor}]};
    }
    let decision = await assess(data);
    if (restricted) {
      if (decision?.outcome !== 'apply' || !Array.isArray(decision.commands) ||
          !decision.commands.every(command => resolvesWait(nodes,command)))
        return keep('Only confirmed delivery may affect a wait in this conversation');
    }
    if (decision?.outcome === 'context' || decision?.outcome === 'clarify') {
      const query = decision.query || record.project || record.subject || record.text?.slice(0,120) || record.id;
      decision = await assess({ ...data, context: await context(record, query) });
    }
    requireInput(['apply','clarify','keep'].includes(decision?.outcome) &&
      typeof decision.reason === 'string' && decision.reason.trim(), 'Invalid GTD evidence decision');
    if (record.kind === 'clarification-dismissed' && decision.outcome === 'apply')
      return keep('Dismissal alone cannot authorize a tree change');
    if (decision.outcome === 'apply') {
      requireInput(Array.isArray(decision.commands) && decision.commands.length, 'Invalid GTD commands');
      if (contact(record) && !decision.commands.every(command => resolvesWait(nodes,command))) {
        const change=proposal(decision.commands,nodes);
        if (!change) return keep('No specific change to confirm');
        return {outcome:'clarify',question:'Should I '+change+'?',
          reason:'Message from '+(record.sender || record.title || 'a contact')+': '+record.text.slice(0,240)};
      }
    }
    if (decision.outcome === 'clarify') requireInput(typeof decision.question === 'string' &&
      decision.question.trim(), 'Missing GTD question');
    return decision;
  }

  async function consume(record, cursor) {
    const key = digest([record.source, record.id, record.version]);
    while (true) {
      // Admitted direct instructions have no cursor and must still finish.
      if (cursor != null) stop?.throwIfAborted();
      const snapshot = read();
      if (snapshot.echo.evidence[key]) return;
      const dismissed = record.kind === 'clarification-dismissed';
      const answerId = dismissed || record.kind === 'clarification-answer' ? record.clarificationId : undefined;
      if (dismissed) {
        // The user removed one specific version of the question. Ignore
        // stale clicks, including a project renamed before Echo caught up.
        const shown = work().requests.find(q => q.id === answerId);
        if (!shown || record.id !== dismissalId(record.threadId, clarificationKey(shown))) return;
      }
      const request = answerId && snapshot.echo.requests[answerId];
      if (answerId && !request) return;
      if (request?.rowId && !currentWait(snapshot,request)) return;
      const prior = priorFor(snapshot, record);
      if (turn(record) && prior.at(-1)?.record?.text === record.text) return;
      if (record.source === 'whatsapp' && !contact(record)) {
        const handled = Object.values(snapshot.echo.evidence).some(e =>
          e.source === 'whatsapp' && e.record?.echoIds?.includes(record.id) && ['added','exists','clarify'].includes(e.result));
        if (handled || prior.some(e => e.addedWait)) return;
      }
      const title = standalone(record) && !prior.length && !record.replyTo && projectTitle(record.text);
      if (title) return createProject(record, title, cursor);
      const incoming = record.source === 'whatsapp' && contact(record);
      const nodes = incoming ? snapshot.nodes.filter(n=>eligibleDelivery(snapshot,n,record.ts)) : snapshot.nodes;
      const reviewed = incoming && privateChat(record) && reviewedDelivery(snapshot,record,nodes);
      const data = { record, nodes: nodes.map(({details,...node}) =>
        ({...node, ...(details && {details:details.text !== undefined ? {path:details.path} : details})})), instructions: snapshot.definition.instructions,
        types: snapshot.definition.types, request, prior };
      const save = decision => trees.transaction('gtd', (tree, definition) => {
        if (tree.revision !== snapshot.revision || definition.instructions !== snapshot.definition.instructions) return;
        for (const [id, q] of Object.entries(tree.echo.requests)) {
          if (id === answerId || (q.source === record.source && q.sourceId === record.id && !q.firstActionFor)) delete tree.echo.requests[id];
        }
        const commands = Array.isArray(decision.commands) ? decision.commands : [];
        const affected = decision.outcome === 'apply' ? applyCommands(tree,definition,commands,record,request) : [];
        if (decision.outcome === 'clarify') tree.echo.requests[key] = { id:key, question:decision.question,
          reason:decision.reason, source:record.source, sourceId:record.id, commands, record,
          ...(request?.firstActionFor && {firstActionFor:request.firstActionFor}),
          ...(request?.mailRequest && {mailRequest:request.mailRequest}),
          ...(request?.rowId && {rowId:request.rowId,waitVersion:request.waitVersion,person:request.person,waitingOn:request.waitingOn}) };
        const addedWait = commands.some(c => c?.op === 'add' && c.type === 'waiting-for') &&
          affected.some(id => tree.nodes.some(n => n.id === id && n.type === 'waiting-for' && n.state === 'waiting'));
        // Personal conversations stay available in Hermes. No raw private
        // text needs to be duplicated in the operational GTD ledger.
        const evidence = privateChat(record)
          ? {id:record.id, source:record.source, author:record.author, ts:record.ts}
          : record;
        tree.echo.evidence[key] = { source:record.source, id:record.id, version:record.version, cursor,
          ...(request?.firstActionFor && {firstActionFor:request.firstActionFor}),
          ...(addedWait && {addedWait}), outcome:decision.outcome, reason:decision.reason, affected, record:evidence };
        return {};
      });
      let decision;
      try {
        decision=reviewed ? keep('Delivery already reviewed via Hermes') : await decide(data);
        if (save(decision)) return;
      } catch (error) {
        // Invalid model commands cannot hold every later instruction hostage.
        // A failed transaction made no writes. Connection failures still retry.
        if (!(error instanceof CommandError)) throw error;
        if (save(privateChat(record) ? keep('No verified change') :
          failedQuestion(record,request,decision?.commands,nodes))) return;
      }
    }
  }
  async function reconcile() {
    await ready();
    while (true) {
      stop?.throwIfAborted();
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
  let progress;
  async function checkSources() {
    await ready();
    const checks = ['Echo','Hermes'].map(name=>({name,status:'Checking'}));
    progress = checks;
    const results = await Promise.allSettled([reconcile,pollHermes].map(async (run,index)=>{
      const check = checks[index];
      try {
        const value = await run?.();
        check.status = 'Last check succeeded';
        if (index === 1 && value?.gmailAllowed === false)
          check.help = 'Gmail withheld. Check the Hermes inbox-sync grant on its device.';
      } catch (error) {
        check.status = 'Check failed';
        check.help = checkHelp(error);
        throw error;
      } finally {
        check.checkedAt = new Date().toISOString();
      }
    }));
    const failure = results.find(result=>result.status==='rejected');
    if (failure) throw Object.assign(new Error(failure.reason.message,{cause:failure.reason}),{checks});
    return checks;
  }
  const round = () => running ??= checkSources().finally(() => { running = progress = undefined; });
  function actions() {
    const { nodes, echo } = read();
    return { actions:nodes.filter(n => n.type === 'next-action' && n.state === 'active' && !n.archived).map(n => ({
      ...(echo?.wakes?.[n.id] && {threadId:echo.wakes[n.id]}),
      id:n.id, text:n.details?.instruction || n.title, show:n.title, ...(n.details?.due && {due:n.details.due}), project:nodes.find(p => p.id === n.parent)?.title || ''
    })) };
  }
  function act(op, input) {
    requireInput(typeof input?.threadId === 'string' && input.threadId.trim(), 'Missing thread identity');
    const key = digest([op,input.threadId,input.operationId || input.id]);
    const fingerprint = digest([input.id,input.project,input.text]);
    const snapshot = read();
    if (op === 'wake' || input.id) {
      const current = snapshot.nodes.find(n => n.id === input.id && n.type === 'next-action');
      if (!current || current.archived || current.state !== 'active') throw new CommandError('Action is no longer available',409);
      const linked = snapshot.echo.wakes?.[input.id];
      if (op === 'wake' ? linked && linked !== input.threadId && linked !== input.previousThreadId : linked !== input.threadId)
        throw new CommandError('Action belongs to another conversation',409);
    }
    const previous = snapshot.echo.actions[key];
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new CommandError('Operation already used with different input',409);
      return {id:previous.id, revision:previous.revision};
    }
    return trees.transaction('gtd', (tree, definition) => {
      let id = input.id;
      if (op === 'wake') {
        // Opening a brief is not completion evidence. Keep the link separate
        // from the public tree and preserve an active project across retries.
        (tree.echo.wakes ||= {})[id] = input.threadId;
      } else if (!id) {
        // Only unlinked deferrals create work. A linked one keeps its due date.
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
    // Keep historical decisions inspectable without asking again about a
    // coding instruction. Answers to ordinary workflow questions remain live.
    return {requests:Object.values(tree.echo.requests).filter(q=>!codingTurn(q.record))
      .filter(q=>!q.rowId || currentWait(tree,q))
      .map(q=>presentQuestion(q,tree.nodes)).filter(Boolean)
      .map(({id,question,reason,firstActionFor,rowId,person,waitingOn})=>{
        const item = tree.nodes.find(n => n.id === (rowId || firstActionFor));
        const who = item?.details?.person || item?.details?.fields?.person || person;
        const what = item?.details?.waitingOn || item?.details?.fields?.['waiting on'] || waitingOn || item?.title;
        if (rowId && what && /^What should change in Athena for “(fulfilled|keep)”/.test(question))
          question = 'Are you still waiting for ' + what + (who ? ' from ' + who : '') + '?';
        return {id,question,reason,...(who && {person:who}),...(what && {waitingOn:what}),
          ...(firstActionFor && {firstActionFor})};
      }),resolutions:[]};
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
  async function reviewMail() {
    await ready();
    // Join the scheduled reader. Echo can fail independently of Hermes.
    const checks=await round().catch(error=>{
      if (!error.checks) throw error;
      return error.checks;
    });
    if (checks.find(check=>check.name==='Hermes')?.status!=='Last check succeeded')
      throw new CommandError('Hermes review failed. Check Athena connection status.',503);
    return {checks};
  }
  return { ready, round, reviewMail, progress:()=>progress, actions, act, work, instruct, evidenceChildren };
}
