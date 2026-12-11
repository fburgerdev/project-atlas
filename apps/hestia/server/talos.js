import { randomUUID } from 'node:crypto';
import { log } from './config.js';
import * as store from './store.js';
import * as repos from './repos.js';
import * as ship from './ship.js';
import { git } from './git.js';
import { ledger, ownsBuilds, legacyBuilder } from './buildguard.js';
import { importLegacy, inspectLegacy, witness } from './talos-migration.js';
import { acceptReplacement, approval, missing, needsHuman, record, terminal } from '../../talos/plans.mjs';
import { deletable, deleteQueued, waiveDeleted } from '../../talos/plans.mjs';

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
function note(thread, id, text, plan) {
  if (store.getThread(thread) && !store.readMessages(thread).some(m => m.id === id))
    store.appendMessage(thread, { id, role: 'user', event: true, auto: true, talosPlan: plan, text });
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
  source = store.getThread(source.id);
  const draft = source.talosDraft;
  if (!draft || source.lastUserAt <= draft.presentedAfter) throw Error('Present the Markdown and wait for Florian to approve it.');
  importLegacy();
  const p = ledger.change(plans => approval(plans, draft, source.id, draft.id));
  const order = p.dependencies.length ? 'After ' + p.dependencies.join(', ') : 'Ready independently';
  note(source.id, 'approved-' + p.id, 'Talos · ' + p.title + '\n' + order + '. ' + p.orderReason, p.id);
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
    const deleted = waiting.filter(id => plans.find(d => d.id === id)?.status === 'deleted');
    let step = p.step, reason = '', next = 'Talos';
    if (p.status === 'queued' && waiting.length) {
      step = replaced.length ? 'Confirm replacement prerequisite' : 'Waiting for another plan';
      reason = waiting.map(id => plans.find(x => x.id === id)?.title || id).join(', ');
      next = replaced.length || deleted.length ? 'Florian' : 'Predecessor builder';
      if (deleted.length) step = 'Review deleted prerequisite';
    } else if (p.status === 'building') {
      step = builder?.activity || builder?.held?.reason || p.step;
      next = builder?.merging ? 'Publisher' : 'Builder';
      if (p.step === 'Waiting for merge approval') { next = 'Florian'; reason = 'Automatic merge is disabled'; }
      if (builder?.remerge) { step = 'Scheduled publication retry'; reason = new Date(builder.remerge.at).toISOString(); next = 'Publisher'; }
      if (builder?.held) reason = builder.held.reason || builder.activity;
      if (p.step === 'Waiting for CI' && builder?.merging) { step = p.step; next = 'GitHub Actions'; reason = 'Required checks for the combined commit'; }
      if (builder?.held?.kind === 'merge') step = p.step;

    } else if (needsHuman(p)) { reason = p.step; next = 'Florian'; }
    else if (terminal(p)) next = 'Complete';
    return { ...p, step, reason, next, waiting, replaced, deleted, canDelete: deletable(p), branch: builder?.repoBranch || p.branch || p.legacy?.branch,
      workers: store.listThreads().filter(t => t.id === p.builder || (p.builder && t.stackOf === p.builder)).map(worker) };
  });
}
export function overview() {
  const plans = inventory();
  const drafts = store.listThreads().filter(t => t.talosDraft && !plans.some(p => p.approval === t.talosDraft.id)).map(t => ({
    ...t.talosDraft, source: t.id, status: 'draft', step: 'Saved draft', next: 'Florian',
    dependencies: t.talosDraft.proposed || [], waiting: [], replaced: [], deleted: [], workers: [], activity: [], canDelete: true,
  }));
  return [...drafts, ...plans];
}

function deleteUnbuilt(id) {
  owner();
  const plans = ledger.read();
  const draft = store.listThreads().find(t => t.talosDraft?.id === id);
  if (draft) {
    if (plans.some(p => p.approval === id)) throw Error('This draft has been handed off. Refresh the overview.');
    store.updateThread(draft.id, { talosDraft: null });
    return { id, status: 'deleted' };
  }
  const p = mutate(id, deleteQueued);
  const source = store.getThread(p.source);
  if (source) {
    const others = plans.filter(other => other.source === p.source && other.id !== id && !terminal(other));
    const waiting = others.length > 0 && others.every(other => !needsHuman(other) && !other.dependencies.includes(id));
    store.updateThread(source.id, { talosLatest: others.at(-1)?.id || null, talosWaiting: waiting,
      ...(source.talosDraft?.id === p.approval ? { talosDraft: null } : {}) });
  }
  return p;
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
export async function finish(id, review) {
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
  const saved = ledger.read().find(p => p.id === b.talosPlan)?.architectureReview;
  const sameCommit = saved?.head === head;
  if (review) {
    if (!['updated', 'unchanged'].includes(review.outcome) || !review.reason?.trim())
      throw Error('Give the architecture review outcome and a brief reason.');
    for (const file of new Set([review.index, review.page])) {
      if (!file || !/\.md$/i.test(file) || !((await git(dir, ['show', head + ':' + file])).trim()))
        throw Error('Name the committed architecture index and a relevant Markdown page.');
    }
    if (review.outcome === 'updated') {
      const changed = await git(dir, ['diff', '--name-only', 'origin/' + b.repoMain + '...' + head, '--', review.index, review.page]);
      if (!changed.trim()) throw Error('Name an architecture page updated by this build.');
    }
  } else if ((b.requiresArchitectureReview || saved) && !sameCommit) {
    throw Error('Review the architecture guide for the integrated commit before publication.');
  }
  mutate(b.talosPlan, p => {
    if (p.builder !== id || p.status !== 'building') throw Error('This builder is no longer active.');
    if (review) p.architectureReview = { ...review, head };
    record(p, 'building', 'Ready for publication', head);
    return p;
  });
  store.updateThread(id, { talosHead: head, talosBranch: b.repoBranch, requiresArchitectureReview: Boolean(review || saved || b.requiresArchitectureReview) });
  return head;
}

export function action(id, name, predecessor, answer) {
  if (name === 'delete') return deleteUnbuilt(id);
  const result = mutate(id, (p, plans) => {
    if (name === 'waive') return waiveDeleted(p, plans, predecessor);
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
  if (['answer','resume','confirm','waive'].includes(name) && result.source) {
    deliverOutcomes(result);
    store.updateThread(result.source, { talosLatest: id, talosWaiting: true });
  }
  return result;
}

function deliverOutcomes(p) {
  const thread = store.getThread(p.source);
  if (!thread) return;
  for (let i = (p.notifiedThrough ?? -1) + 1; i < p.activity.length; i++) {
    const event = p.activity[i];
    if (!['merged','decision','stuck','reconcile','superseded'].includes(event.status) && event.step !== 'Prerequisite decision needed') continue;
    const key = 'talos-' + p.id + '-' + (i + 1);
    const evidence = p.activity.slice(0, i).filter(a => a.detail).slice(-3).map(a => a.step + ' · ' + a.detail);
    note(p.source, key, [p.title + ' · ' + event.step, event.detail, ...evidence].filter(Boolean).join('\n'), p.id);
    // Persist the inbox wakeup and its receipt together. A restart after the
    // message append or after the wakeup can finish the remaining operation.
    if ((thread.talosReceipts?.[p.id] ?? -1) < i) {
      store.updateThread(thread.id, { talosLatest: p.id, talosWaiting: false,
        talosReceipts: { ...thread.talosReceipts, [p.id]: i },
        ...(thread.state === 'working' ? {} : { state: 'ready', queuedAt: Date.now(), deferred: false, archived: false }) });
    }
    mutate(p.id, now => { now.notifiedThrough = i; return now; });
  }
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
    if ((b.requiresArchitectureReview || p.architectureReview) && p.architectureReview?.head !== evidence.head)
      throw Error('The publication candidate needs a new architecture review.');
    p.candidate = evidence;
    p.verifyAfter = 0;
    p.verifyTries = 0;
    p.branch = b.repoBranch;
    record(p, 'building', 'Publishing tested commit', evidence.head);
    return p;
  });
}

async function advance(p, send, {isRunning = () => false, autoMerge = true}) {
  if (!ownsBuilds()) return;
  deliverOutcomes(p);
  if (p.status === 'reconcile' && !checkedLegacy.has(p.id)) {
    checkedLegacy.add(p.id);
    inspectLegacy(p).catch(() => checkedLegacy.delete(p.id));
  }
  if (terminal(p) || needsHuman(p)) return;
  if (p.status === 'queued') {
    const plans = ledger.read();
    const unmet = missing(p, plans);
    const old = unmet.find(id => plans.find(d => d.id === id)?.replacedBy);
    if (old && p.review !== old) {
      const why = 'Confirm the replacement for predecessor ' + old + ' in Talos.';
      p = mutate(p.id, now => { now.review = old; record(now, 'queued', 'Prerequisite decision needed', why); return now; });
      deliverOutcomes(p);
    }
    if (unmet.length) return;
    p = mutate(p.id, (now, latest) => {
      if (now.status !== 'queued' || now.builder || missing(now, latest).length) return;
      now.builder = store.newId();
      record(now, 'building', 'Starting builder');
      return now;
    });
  }
  if (p?.status !== 'building') return;
  let b = store.getThread(p.builder);
  if (!b) {
    if (p.dispatched) { mutate(p.id, now => { record(now, 'stuck', 'Builder thread missing', p.builder); return now; }); return; }
    b = store.createThread({ id: p.builder, title: 'Build ' + p.title, kind: 'talos-builder',
      fields: { hidden: true, talosPlan: p.id, repo: p.repo, repoSet: true, requiresArchitectureReview: true } });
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
  const dispatchId = 'talos-dispatch-' + p.id;
  if (!b.messageCount && !store.readMessages(b.id).some(m => m.id === dispatchId)) {
    const previous = p.replaces && inventory().find(x => x.id === p.replaces);
    const recovery = previous ? '\n\nReplacement for ' + previous.id + '. Review its preserved work before implementing.\n' +
      JSON.stringify({ builder: previous.builder, branch: previous.branch, legacy: previous.legacy, evidence: previous.evidence }) : '';
    send(b.id, 'Implement the approved Markdown in ' + p.repo + '. Use open_repo and finish_plan.\n\n' + p.markdown + recovery, { auto: true, eventId: dispatchId });
  }
  if (!p.dispatched) { mutate(p.id, now => { now.dispatched = true; return now; }); return; }
  if (b.state === 'working' || b.interrupted || b.remerge || ship.isShipping(b.id) || isRunning(b.id)) return;
  if (p.candidate) {
    if (p.verifyAfter > Date.now()) return;
    try { if (await verify(p)) return; }
    catch (err) {
      if (!ownsBuilds()) return;
      mutate(p.id, now => {
        now.verifyTries = (now.verifyTries || 0) + 1;
        if (now.verifyTries >= 3) record(now, 'stuck', 'Cannot verify publication after three attempts', err.message);
        else {
          now.verifyAfter = Date.now() + now.verifyTries * 30_000;
          record(now, 'building', 'Retrying target verification', err.message);
        }
        return now;
      });
      return;
    }
  }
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
