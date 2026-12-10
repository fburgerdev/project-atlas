import { randomUUID } from 'node:crypto';
import { log } from './config.js';
import * as store from './store.js';
import * as repos from './repos.js';
import * as ship from './ship.js';
import { git } from './git.js';
import { ledger, ownsBuilds, legacyBuilder } from './buildguard.js';
import { importLegacy, inspectLegacy, witness } from './talos-migration.js';
import { acceptReplacement, approval, missing, needsHuman, record, terminal } from '../../talos/plans.mjs';

function owner() {
  if (!ownsBuilds()) throw Error('Talos is waiting for the build owner. Check the laptop/Pi handover.');
}
function mutate(id, fn) {
  owner();
  return ledger.change(plans => {
    const plan = plans.find(p => p.id === id);
    if (!plan) throw Error('Unknown plan ' + id);
    return fn(plan, plans);
  });
}
function note(thread, id, text) {
  if (store.getThread(thread) && !store.readMessages(thread).some(m => m.id === id))
    store.appendMessage(thread, { id, role: 'user', event: true, auto: true, text });
}
export function propose(source, {repo, title, markdown, scopes = [], proposed = [], replaces = null}) {
  owner();
  if (!source || source.talosPlan || source.stackOf || legacyBuilder(source)) throw Error('Propose plans in the source conversation.');
  const full = repos.repoName(repo || source.repo);
  if (!full || !markdown?.trim() || !title?.trim() || !scopes.length) throw Error('Give the repository, plan title, complete Markdown and affected paths.');
  const draft = { id: randomUUID(), repo: full.toLowerCase(), title, markdown, scopes: [...new Set(scopes)],
    proposed: [...new Set(proposed)], replaces, presentedAfter: source.lastUserAt };
  store.appendMessage(source.id, { role: 'assistant', parts: [{ type: 'text', text: markdown }], talosDraft: draft.id });
  store.updateThread(source.id, { talosDraft: draft });
  return draft;
}

export function approve(source) {
  owner();
  const draft = source.talosDraft;
  if (!draft || source.lastUserAt <= draft.presentedAfter) throw Error('Present the Markdown and wait for Florian to approve it.');
  importLegacy();
  const p = ledger.change(plans => approval(plans, draft, source.id, draft.id));
  const order = p.dependencies.length ? 'After ' + p.dependencies.join(', ') : 'Ready independently';
  note(source.id, 'approved-' + p.id, 'Talos · ' + p.title + '\n' + order + '. ' + p.orderReason);
  store.updateThread(source.id, { repo: source.repo || p.repo, talosLatest: p.id,
    talosWaiting: !(terminal(p) || needsHuman(p)) });
  return p;
}

export function inventory() {
  const plans = ledger.read();
  return plans.map(p => {
    const builder = store.getThread(p.builder);
    const worker = t => ({ id: t.id, title: t.title, branch: t.repoBranch || t.talosBranch, step: t.activity || t.taskState || t.state });
    const waiting = missing(p, plans);
    const replaced = waiting.filter(id => plans.find(d => d.id === id)?.replacedBy);
    let step = p.step, reason = '', next = 'Talos';
    if (p.status === 'queued' && waiting.length) {
      step = replaced.length ? 'Confirm replacement prerequisite' : 'Waiting for another plan';
      reason = waiting.map(id => plans.find(x => x.id === id)?.title || id).join(', ');
      next = replaced.length ? 'Florian' : 'Predecessor builder';
    } else if (p.status === 'building') {
      step = builder?.activity || builder?.held?.reason || p.step;
      next = builder?.merging ? 'Publisher' : 'Builder';
      if (p.step === 'Waiting for merge approval') { next = 'Florian'; reason = 'Automatic merge is disabled'; }
      if (builder?.remerge) { step = 'Scheduled publication retry'; reason = new Date(builder.remerge.at).toISOString(); next = 'Publisher'; }
      if (builder?.held) reason = builder.held.reason || builder.activity;
      if (p.step === 'Waiting for CI' && builder?.merging) reason = 'Required checks for the combined commit';

    } else if (needsHuman(p)) { reason = p.step; next = 'Florian'; }
    else if (terminal(p)) next = 'Complete';
    return { ...p, step, reason, next, waiting, replaced, branch: builder?.repoBranch || p.branch || p.legacy?.branch,
      workers: store.listThreads().filter(t => t.id === p.builder || (p.builder && t.stackOf === p.builder)).map(worker) };
  });
}
export function report(id, status, step, detail) {
  const b = store.getThread(id);
  if (!b?.talosPlan || !step?.trim()) throw Error('Only the accountable builder can report progress.');
  return mutate(b.talosPlan, p => {
    if (p.builder !== id || p.status !== 'building') throw Error('This builder is no longer active.');
    if (!['building', 'decision', 'stuck'].includes(status)) throw Error('Unknown build state.');
    if (status !== 'building' && !detail?.trim()) throw Error('Include evidence, attempted fixes and the decision or obstacle.');
    record(p, status, step, detail);
    return p;
  });
}
export async function finish(id) {
  const b = store.getThread(id);
  if (!b?.talosPlan || !b.repoBranch || !repos.holds(b.repo, id)) throw Error('Open the assigned builder worktree first.');
  if (store.listThreads().some(t => t.stackOf === id && ['queued','running','stuck'].includes(t.taskState))) throw Error('Integrate outstanding workers first.');
  const dir = repos.dirFor(id, b.repo);
  if ((await git(dir, ['status', '--porcelain'])).trim()) throw Error('Commit the finished work first.');
  if (b.stack) {
    await git(dir, ['fetch', 'origin', 'refs/heads/' + b.stack.branch]);
    await git(dir, ['merge-base', '--is-ancestor', 'FETCH_HEAD', 'HEAD']).catch(() => { throw Error('Integrate the workers’ stack into this worktree first.'); });
  }
  const head = (await git(dir, ['rev-parse', 'HEAD'])).trim();
  if (head === (await git(dir, ['rev-parse', 'origin/' + b.repoMain])).trim()) throw Error('The plan has no implementation commit.');
  report(id, 'building', 'Ready for publication', head);
  store.updateThread(id, { talosHead: head, talosBranch: b.repoBranch });
  return head;
}

export function action(id, name, predecessor, answer) {
  return mutate(id, (p, plans) => {
    if (name === 'confirm') return acceptReplacement(plans, p, predecessor);
    if (name === 'answer' && ['stuck','decision'].includes(p.status) && p.builder && store.getThread(p.builder)) {
      if (!answer?.trim()) throw Error('Enter the decision or the resolved obstacle.');
      record(p, 'building', 'Florian replied', answer);
      p.reply = { id: randomUUID(), text: answer };
      return p;
    }
    if (name === 'resume' && p.status === 'preserved') {
      record(p, 'queued', 'Florian resumed this waiting item');
      return p;
    }
    if (name === 'verify' && p.status === 'reconcile') {
      checkedLegacy.delete(id);
      return p;
    }
    throw Error('Use a separately approved replacement or confirm its prerequisite.');
  });
}

function notify(p) {
  if (!p.source || !store.getThread(p.source)) return;
  const last = p.activity.at(-1);
  const event = 'talos-' + p.id + '-' + p.activity.length;
  note(p.source, event, [p.title + ' · ' + p.step, last.detail, p.evidence?.merge?.commit,
    ...p.activity.filter(a => a.detail && a !== last).slice(-3).map(a => a.step + ' · ' + a.detail)].filter(Boolean).join('\n'));
  const t = store.getThread(p.source);
  store.updateThread(t.id, { talosLatest: p.id, talosWaiting: false,
    ...(t.state === 'working' ? {} : { state: 'ready', queuedAt: Date.now(), deferred: false, archived: false }) });
  mutate(p.id, now => { now.delivered = event; return now; });
}
const checkedLegacy = new Set();
const verifying = new Set();

async function verify(p) {
  if (verifying.has(p.id)) return;
  verifying.add(p.id);
  try {
    const merge = await witness(p.repo, p.candidate.base, p.candidate.head);
    if (merge && ownsBuilds()) mutate(p.id, now => {
      if (now.status !== 'building' || now.candidate?.head !== merge.commit) return;
      now.evidence = { ci: now.candidate, merge };
      record(now, 'merged', 'Verified merge into ' + merge.base, merge.commit);
      return now;
    });
    return merge;
  } finally { verifying.delete(p.id); }
}
export function candidate(b, evidence) {
  return mutate(b.talosPlan, p => {
    if (p.status !== 'building' || p.builder !== b.id) throw Error('Builder no longer owns this plan.');
    p.candidate = evidence;
    p.branch = b.repoBranch;
    record(p, 'building', 'Publishing tested commit', evidence.head);
    return p;
  });
}

async function advance(p, send, {isRunning = () => false, autoMerge = true}) {
  if (!ownsBuilds()) return;
  if (p.status === 'reconcile' && !checkedLegacy.has(p.id)) {
    checkedLegacy.add(p.id);
    inspectLegacy(p).catch(() => checkedLegacy.delete(p.id));
  }
  if (['merged','decision','stuck','reconcile','superseded'].includes(p.status)) {
    if (p.delivered !== 'talos-' + p.id + '-' + p.activity.length) notify(p);
    return;
  }
  if (p.status === 'queued') {
    const plans = ledger.read();
    const unmet = missing(p, plans);
    const old = unmet.find(id => plans.find(d => d.id === id)?.replacedBy);
    if (old && p.review !== old) {
      const why = 'Confirm the replacement for predecessor ' + old + ' in Talos.';
      p = mutate(p.id, now => { now.review = old; record(now, 'queued', 'Prerequisite decision needed', why); return now; });
      notify(p);
    }
    if (unmet.length) return;
    p = mutate(p.id, now => {
      now.builder = store.newId();
      record(now, 'building', 'Starting builder');
      return now;
    });
  }
  if (p.status !== 'building') return;
  let b = store.getThread(p.builder);
  if (!b) {
    if (p.dispatched) { mutate(p.id, now => { record(now, 'stuck', 'Builder thread missing', p.builder); return now; }); return; }
    b = store.createThread({ id: p.builder, title: 'Build ' + p.title, kind: 'talos-builder',
      fields: { hidden: true, talosPlan: p.id, repo: p.repo, repoSet: true } });
  }
  if (p.reply) {
    if (b.state === 'working' || isRunning(b.id) || ship.isShipping(b.id)) return;
    if (!store.readMessages(b.id).some(m => m.id === p.reply.id)) {
      store.updateThread(b.id, { talosHead: null, talosStop: '', auto: null });
      send(b.id, p.reply.text, { auto: true, eventId: p.reply.id });
    }
    mutate(p.id, now => { delete now.reply; return now; });
    return;
  }
  if (!b.messageCount) {
    send(b.id, 'Implement the approved Markdown in ' + p.repo + '. Use open_repo and finish_plan.\n\n' + p.markdown, { auto: true });
  }
  if (!p.dispatched) { mutate(p.id, now => { now.dispatched = true; return now; }); return; }
  if (b.state === 'working' || b.interrupted || b.remerge || ship.isShipping(b.id) || isRunning(b.id)) return;
  if (p.candidate && await verify(p)) return;
  if (!ownsBuilds()) return;
  if (b.talosHead && b.repoBranch && !b.talosStop) {
    if (autoMerge) ship.afterTurn(b.id).catch(() => {});
    else if (p.step !== 'Waiting for merge approval') report(b.id, 'building', 'Waiting for merge approval', 'Florian can approve publication from the builder repo panel.');
  } else if (!store.listThreads().some(t => t.stackOf === b.id && ['queued','running'].includes(t.taskState))) {
    const last = store.readMessages(b.id).filter(m => m.role === 'assistant').at(-1);
    const detail = b.talosStop || b.error || last?.parts?.filter(x => x.type === 'text').at(-1)?.text || 'No finished commit, scheduled retry, or active worker.';
    report(b.id, 'stuck', 'Builder stopped with no active recovery', detail);
  }
}

// One slow remote must not hold up the scheduler for other plans.
const advancing = new Set();
export async function pump(send, options = {}) {
  if (!ownsBuilds()) return;
  importLegacy();
  await Promise.all(ledger.read().map(async plan => {
    if (advancing.has(plan.id)) return;
    advancing.add(plan.id);
    try { await advance(plan, send, options); }
    catch (err) {
      log('Talos ' + plan.id + ': ' + err.message);
      if (ownsBuilds()) mutate(plan.id, now => {
        if (now.status !== 'building') return;
        record(now, 'stuck', 'Execution needs recovery', err.message);
        return now;
      });
    } finally { advancing.delete(plan.id); }
  }));
}
