import { shortTitle } from './gtd-storage.mjs';
import { reviewGtd } from './gtd-review.mjs';
import { replaceSnapshot } from './replace.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Manual and scheduled callers join the same run, including its answer pass.
function shared(task) {
  let running;
  return () => running ??= Promise.resolve().then(task).finally(() => { running = undefined; });
}

export function dashboardService({ dir, service, trees, settingsUrl, readCalendar, echoMinutes,
  appFile = new URL('../AGENTS.md', import.meta.url) }) {
  const file = path.join(dir, 'dashboard-history.json');
  let state = { changes: [], graph: null };
  let historyError, saveError;
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(saved?.changes) || !saved.changes.every(entry =>
      typeof entry?.at === 'string' && typeof entry?.summary === 'string') ||
      !(saved.graph === null || (Array.isArray(saved.graph) && saved.graph.every(node => typeof node?.id === 'string'))))
      throw new Error('Invalid dashboard history');
    state = saved;
  }
  catch (error) { if (error.code !== 'ENOENT') historyError = 'Cannot read dashboard history'; }
  function persist(next) {
    if (historyError) return;
    try {
      writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      replaceSnapshot(file);
      state = next;
      saveError = undefined;
    } catch { saveError = 'Cannot save dashboard history'; }
  }
  function record(summary, graph = state.graph) {
    const entry = { at: new Date().toISOString(), summary };
    const changes = [entry, ...state.changes].slice(0, 40);
    persist({ ...state, changes, graph, ...(state.graph && graph !== state.graph && {lastChange:entry}) });
  }
  const graphRead = shared(async () => {
    await service.ready();
    const tree = trees.read('gtd');
    const { nodes, revision, echo } = tree;
    const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(new Date());
    const graph = {source:'Athena', nodes, revision, reviewing:!!echo?.pending, review:reviewGtd(tree,today)};
    const previous = state.graph;
    if (!previous) record('Loaded ' + graph.nodes.length + ' GTD items from Athena', graph.nodes);
    else if (JSON.stringify(previous) !== JSON.stringify(graph.nodes)) {
      const before = new Map(previous.map(node => [node.id, node]));
      const examples = [];
      let added = 0, edited = 0;
      for (const node of graph.nodes) {
        const old = before.get(node.id);
        if (!old) {
          added++;
          examples.push('Added ' + node.title);
        } else if (JSON.stringify(old) !== JSON.stringify(node)) {
          edited++;
          examples.push(old.state !== node.state ? node.title + ' → ' + node.state : 'Updated ' + node.title);
        }
        before.delete(node.id);
      }
      for (const old of before.values()) examples.push('Removed ' + old.title);
      const counts = [added && added+' added', edited && edited+' edited', before.size && before.size+' removed'].filter(Boolean);
      record(examples.length ? counts.join(', ') + ' · ' + examples.slice(0,3).join(' · ') : 'GTD item order changed', graph.nodes);
    }
    return {...graph,nodes:nodes.map(n=>{
      const caption=shortTitle(n);
      return caption===n.title ? n : {...n,caption};
    })};
  });
  let checks = [{ name: 'Echo', status: 'Not checked yet' }];
  let roundErrors = [], checkedAt, help;
  const round = shared(async () => {
    try {
      checks = await service.round() || [{name:'Echo',status:'Last check succeeded'}];
      roundErrors = [];
      help = '';
    } catch (error) {
      console.error('Athena reconciliation:', error.message);
      help = /Codex invocation failed/.test(error.message) ? 'Check the Codex CLI and sign-in on the Athena device.' :
        /echo\/(revision|diff)/i.test(error.message) ? 'Check the Echo publisher in Atlas.' : '';
      checks = error.checks || [{name:'Echo',status:'Check failed'}];
      roundErrors = checks.filter(check=>check.status==='Check failed').map(check=>check.name+' check failed');
    } finally {
      checkedAt = new Date().toISOString();
      const lastSuccess = { ...state.lastSuccess };
      for (const check of checks) {
        if (check.status === 'Last check succeeded') lastSuccess[check.name] = check.checkedAt || checkedAt;
      }
      persist({ ...state, lastSuccess });
    }
    return checks;
  });
  async function snapshot(refresh = false) {
    const errors = [];
    if (refresh) await round();
    let graph = await graphRead().catch(() => {
      errors.push('Could not read the current GTD graph from Athena');
      return { source:'Athena', nodes:[] };
    });
    const current = service.progress?.();
    const connections = [{ name: 'Athena', status: errors.length ? 'Graph unavailable' : 'Graph loaded' }, ...(current || checks).map(check => ({
      ...check, checkedAt:check.checkedAt || (current ? undefined : checkedAt),
      lastSuccess:check.status === 'Last check succeeded' && check.checkedAt || state.lastSuccess?.[check.name], minutes:echoMinutes,
      ...(check.name === 'Echo' && !check.help && check.status === 'Check failed' && {help}),
    }))];
    if (readCalendar) {
      try {
        const { entries } = await readCalendar();
        const ids = new Set(graph.nodes.map(node => node.id));
        const calendar = entries.map(entry => ({
          id: 'chronos/' + entry.id, type: 'calendar', state: entry.kind==='landscape'?'Tentative':entry.kind, start:entry.start,
          title: [entry.when || entry.start, entry.title].filter(Boolean).join(' — '),
          parent: [entry.assignments?.athena].flat().find(id=>ids.has(id)) || null
        }));
        // The dashboard history tracks Athena's own tree. Dates are read live.
        graph = {...graph, nodes:[...graph.nodes, ...calendar]};
        connections.push({name:'Work calendar',status:'Calendar loaded'});
      } catch {
        errors.push('Could not read the Athena work calendar');
      }
    }
    if (current) errors.push(...current.filter(c=>c.status==='Check failed').map(c=>c.name+' check failed'));
    else errors.push(...roundErrors);
    if (refresh) record(errors.length ? 'Refresh incomplete: ' + errors.join('. ') : 'Refreshed GTD, checked the feed and reconsidered answers');
    const instructions = { app: '', workflow: '' };
    try { instructions.app = readFileSync(appFile, 'utf8').trim(); }
    catch { errors.push('Cannot read Athena AGENTS.md'); }
    try {
      const value = trees.readDefinition('gtd').instructions;
      if (typeof value !== 'string') throw new Error();
      instructions.workflow = value;
    } catch { errors.push('Cannot read GTD workflow instructions'); }
    if (historyError) errors.push(historyError);
    if (saveError) errors.push(saveError);
    return { graph, instructions, connections, settingsUrl, changes: state.changes, lastChange:state.lastChange, errors };
  }
  return { read: () => snapshot(), refresh: shared(() => snapshot(true)), round };
}
