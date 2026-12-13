import { replaceSnapshot } from './replace.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

export function parseRows(text) {
  if (typeof text !== 'string') throw new Error('Mnemo note has no text');
  const rows = new Map(), duplicates = new Set();
  let active = false, section = '';
  for (const line of text.split(/\r?\n/)) {
    if (/^#\s/.test(line)) {
      active = /^#\s+Waiting on a person\s*$/i.test(line);
      section = '';
    } else if (/^##\s/.test(line)) {
      section = line.slice(2).trim();
    } else if (active && section && line.startsWith('|')) {
      // A wikilink can have a display alias, and Markdown allows escaped pipes.
      const cells = line.trimEnd().slice(1).match(/(?:\[\[[^\]]*\]\]|\\.|[^|\\])*\|/g);
      if (!cells || cells.length < 3) continue;
      const [person, waitingOn] = cells.map(c => c.slice(0, -1).trim());
      if (!person || !waitingOn || /^(person|[-:\s]+)$/i.test(person)) continue;
      const id = hash(section, person, line);
      if (rows.has(id)) duplicates.add(id);
      rows.set(id, { id, section, person, waitingOn, line });
    }
  }
  for (const id of duplicates) rows.delete(id);
  return [...rows.values()];
}

const blank = () => ({ cursor: null, rows: {}, items: {}, receipts: {} });
function decisions(s, rowId) {
  return Object.values(s.items).flatMap(item => item.decisions.filter(d => d.rowId === rowId))
    .sort((a, b) => b.date - a.date || b.changedAt - a.changedAt);
}
function current(s, record) {
  const { row } = record;
  if (record.applied) return {};
  const active = decisions(s, row.id).filter(d => !record.dismissed.includes(d.id));
  const fulfilled = record.confirmed || active.find(d => d.outcome === 'fulfilled');
  if (fulfilled) return { resolution: { ...row, id: fulfilled.id } };
  const question = active.find(d => d.outcome === 'clarify');
  if (!question) return {};
  const followup = record.followup?.original === question.id ? record.followup : null;
  return { request: { ...row, id: followup?.id || question.id, question: followup?.question || question.question,
    reason: question.reason }, original: question.id };
}

export function waitingService({ dir, note, changes, answers, assessMessage, assessAnswer, now = Date.now }) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'waiting.json');
  let state;
  try { state = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; state = blank(); }
  // Serialize all edits, including receipts received during model calls. Publish the
  // new in-memory snapshot only after the replacement file is on disk.
  let tail = Promise.resolve();
  function transaction(fn) {
    const run = tail.then(async () => {
      const draft = structuredClone(state);
      const result = await fn(draft);
      const json = JSON.stringify(draft);
      if (json !== JSON.stringify(state)) {
        writeFileSync(file + '.tmp', json, { mode: 0o600, flush: true });
        replaceSnapshot(file);
        state = draft;
      }
      return result;
    });
    tail = run.catch(() => {});
    return run;
  }

  async function refresh(s) {
    const live = parseRows((await note()).text);
    const observed = now();
    s.rows = Object.fromEntries(live.map(row => [row.id, s.rows[row.id] ||
      { row, since: observed, dismissed: [] }]));
    for (const item of Object.values(s.items)) {
      item.decisions = item.decisions.filter(d => s.rows[d.rowId]);
    }
  }
  const poll = () => transaction(async s => {
    await refresh(s);
    const since = s.cursor ?? 0;
    let gmailSince = s.gmailCursors?.[s.gmailAccount] ?? since;
    let feed = await changes(since, gmailSince);
    const account = feed.gmailRead?.account;
    if (account && account !== s.gmailAccount) {
      const cursor = s.gmailCursors?.[account] ?? 0;
      if (gmailSince !== cursor) {
        gmailSince = cursor;
        feed = await changes(since, gmailSince);
        if (feed.gmailRead?.account !== account) throw new Error('Hermes Gmail account changed during poll');
      }
    }
    if (!Array.isArray(feed.changes) || !Number.isSafeInteger(feed.fetchedAt) || feed.fetchedAt < (s.cursor ?? 0))
      throw new Error('Invalid Hermes cursor');
    if (s.cursor === null) {
      for (const change of feed.changes) {
        if (change.type === 'removed') delete s.items[hash(change.id)];
        else s.items[hash(change.item.id)] = { baseline: true, decisions: [] };
      }
    } else {
      // Only the final snapshot of an item in this batch can create work.
      const latest = new Map(), earliest = new Map();
      for (const change of feed.changes) {
        const gmail = (change.item || change).provider === 'gmail';
        if (change.changedAt <= (gmail ? gmailSince : since)) continue;
        if (!Number.isSafeInteger(change.changedAt) || change.changedAt > feed.fetchedAt ||
          !['added', 'updated', 'removed'].includes(change.type)) throw new Error('Invalid Hermes change');
        const id = change.type === 'removed' ? change.id : change.item?.id;
        if (!id) throw new Error('Missing Hermes item ID');
        if (change.item) earliest.set(id, Math.min(earliest.get(id) ?? Infinity, Number(change.item.date) || 0));
        latest.set(id, change);
      }
      for (const [id, change] of latest) {
        const key = hash(id);
        if (change.type === 'removed') { delete s.items[key]; continue; }
        if (s.items[key]?.baseline) continue;
        const { item } = change;
        const { state: inboxState, grey, ...evidence } = item;
        const digest = hash(evidence);
        if (s.items[key]?.digest === digest) continue;
        const date = Math.min(earliest.get(id), s.items[key]?.date ?? Infinity);
        const rows = Object.values(s.rows).filter(r => !r.applied && !r.confirmed && r.since < date &&
          r.since < change.changedAt).map(r => r.row);
        const result = rows.length ? await assessMessage({ item, rows }) : [];
        if (!Array.isArray(result)) throw new Error('Invalid evidence result');
        const allowed = new Set(rows.map(r => r.id));
        const evaluated = result.map(d => {
          if (!allowed.delete(d.rowId) || !['keep','clarify','fulfilled'].includes(d.outcome) ||
              typeof d.reason !== 'string' || (d.outcome === 'clarify' && !d.question))
            throw new Error('Invalid evidence decision');
          const previous = s.items[key]?.decisions.find(old => old.rowId === d.rowId);
          if (previous?.outcome === d.outcome && previous.question === d.question && previous.reason === d.reason) return previous;
          return { ...d, date, changedAt: change.changedAt, id: randomUUID() };
        });
        s.items[key] = { digest, date, decisions: evaluated };
      }
    }
    for (const record of Object.values(s.rows)) {
      const { original, request } = current(s, record);
      if (original && record.visible !== original) record.followup = { original, id: randomUUID(), question: request.question };
      if (!original) delete record.followup;
      record.visible = original;
    }
    if (account) {
      if (!Number.isSafeInteger(feed.gmailFetchedAt) || feed.gmailFetchedAt < gmailSince) throw new Error('Invalid Hermes Gmail cursor');
      (s.gmailCursors ||= {})[account] = feed.gmailFetchedAt;
      s.gmailAccount = account;
    }
    s.cursor = feed.fetchedAt;
  });
  const pullAnswers = () => transaction(async s => {
    await refresh(s);
    const result = await answers();
    if (!Array.isArray(result.answers)) throw new Error('Invalid Hestia answers');
    for (const answer of result.answers) {
      for (const record of Object.values(s.rows)) {
        const { request, original } = current(s, record);
        if (!request || request.id !== answer.id) continue;
        const choice = answer.choice === 'text' ? await assessAnswer({ request, text: answer.text }) : answer.choice;
        if (choice === 'fulfilled') record.confirmed = { id: randomUUID() };
        else if (choice === 'keep') record.dismissed.push(...decisions(s, record.row.id).map(d => d.id));
        else if (choice === 'clarify') record.followup = { original, id: randomUUID(),
          question: 'Does this fulfill "' + request.waitingOn + '", or should it stay open?' };
        else throw new Error('Invalid clarification choice');
        break;
      }
    }
  });
  const work = () => transaction(async s => {
    await refresh(s);
    const requests = [], resolutions = [];
    for (const r of Object.values(s.rows)) {
      const { request, resolution } = current(s, r);
      if (request) {
        const { id, question, person, waitingOn, reason } = request;
        requests.push({ id, question, person, waitingOn, reason });
      }
      if (resolution) resolutions.push(resolution);
    }
    return { requests, resolutions };
  });
  const applied = (id, result) => transaction(s => {
    if (!['removed', 'gone', 'applied', 'stale'].includes(result) || typeof id !== 'string') return false;
    if (Object.hasOwn(s.receipts, id)) return s.receipts[id] === result;
    for (const r of Object.values(s.rows)) {
      if (current(s, r).resolution?.id === id) {
        r.applied = true;
        s.receipts[id] = result;
        return true;
      }
    }
    return false;
  });
  function evidenceChildren(parent) {
    if (parent === 'evidence') {
      const assessed = new Set(Object.values(state.items).flatMap(item=>item.decisions.map(d=>d.rowId)));
      return Object.values(state.rows).map(({row}) => ({
        id:'evidence/'+row.id, title:row.person+' · '+row.waitingOn, hasChildren:assessed.has(row.id)
      }));
    }
    const id = parent.slice('evidence/'.length);
    if (!Object.hasOwn(state.rows,id)) return [];
    return decisions(state,id).map(d => ({id:d.id,title:[d.outcome,d.reason,d.question].filter(Boolean).join(' · '),hasChildren:false}));
  }
  return { poll, pullAnswers, work, applied, evidenceChildren };
}

