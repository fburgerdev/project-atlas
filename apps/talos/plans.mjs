// The executor is the device that owns Hestia's threads. Read through on every
// transaction so a completed handover is visible without restarting the server.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const terminal = p => ['merged', 'superseded'].includes(p.status);
export const needsHuman = p => ['decision', 'stuck', 'reconcile', 'preserved'].includes(p.status);
export function record(plan, status, step, detail = '') {
  plan.status = status;
  plan.step = step;
  plan.activity.push({ at: Date.now(), status, step, detail });
}
export function planStore(dir) {
  const file = path.join(dir, 'plans.json');
  function read() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  function change(fn) {
    const plans = read();
    const result = fn(plans);
    if (result !== undefined) {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(plans, null, 2), { mode: 0o600, flush: true });
      fs.renameSync(tmp, file);
    }
    return result;
  }
  return { read, change };
}

const overlaps = (a, b) => a.some(x => b.some(y => x === y || x.startsWith(y + '/') || y.startsWith(x + '/')));
export const missing = (p, plans) => p.dependencies.filter(id => !plans.some(d => d.id === id && d.status === 'merged'));

export function approval(plans, draft, source, key) {
  const previous = plans.find(p => p.approval === key);
  if (previous) return previous;
  const { repo, title, markdown, scopes, proposed, replaces } = draft;
  const old = replaces && plans.find(p => p.id === replaces);
  if (replaces && (!old || !needsHuman(old) || old.repo !== repo))
    throw Error('A replacement needs a blocked plan in the same repository.');
  const dependencies = [];
  const reasons = [];
  for (const id of proposed) {
    const dep = plans.find(p => p.id === id);
    if (!dep || id === replaces) throw Error('Unknown or invalid predecessor ' + id);
    if (dep.status === 'merged') reasons.push(id + ' already merged.');
    else { dependencies.push(id); reasons.push('Approved predecessor ' + id); }
  }
  for (const p of plans) {
    if (p.repo !== repo || terminal(p) || p.id === replaces || p.legacy || dependencies.includes(p.id)) continue;
    if (overlaps(scopes, p.scopes)) {
      // A replacement may be a prerequisite of this existing plan. Its
      // dependents remain held until Florian reconciles their prerequisites.
      if (replaces && reaches(plans, p.id, replaces)) continue;
      dependencies.push(p.id);
      reasons.push('Overlapping scope with ' + p.title + ' (' + p.id + ').');
    }
  }
  const plan = { id: randomUUID(), approval: key, source, title, markdown, repo, scopes, proposed,
    dependencies, orderReason: reasons.join(' ') || 'No unfinished predecessor in the refreshed inventory.',
    replaces, activity: [], created: Date.now() };
  if (old) {
    if (dependencies.some(id => reaches(plans, id, replaces))) throw Error('Replacement would depend on its own dependent.');
    old.replacedBy = plan.id;
    record(old, 'superseded', 'Replaced by ' + plan.id);
  }
  record(plan, 'queued', 'Approved', plan.orderReason);
  plans.push(plan);
  return plan;
}

function reaches(plans, from, to, seen = new Set()) {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return !!plans.find(p => p.id === from)?.dependencies.some(id => reaches(plans, id, to, seen));
}

export function acceptReplacement(plans, plan, oldId) {
  const old = plans.find(p => p.id === oldId);
  const next = plans.find(p => p.id === old?.replacedBy);
  if (plan.status !== 'queued' || !next || !plan.dependencies.includes(oldId))
    throw Error('This prerequisite has no replacement to confirm.');
  if (reaches(plans, next.id, plan.id)) throw Error('This dependency would create a cycle.');
  plan.dependencies = [...new Set(plan.dependencies.map(id => id === oldId ? next.id : id))];
  plan.orderReason += ' Florian confirmed ' + next.id + ' replaces ' + oldId + '.';
  delete plan.review;
  record(plan, 'queued', 'Florian confirmed replacement prerequisite', oldId + ' → ' + next.id);
  return plan;
}
