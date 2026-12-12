import { readFileSync, renameSync, writeFileSync } from 'node:fs';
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
  function record(summary, graph = state.graph) {
    if (historyError) return;
    const changes = [{ at: new Date().toISOString(), summary }, ...state.changes].slice(0, 40);
    try {
      writeFileSync(file + '.tmp', JSON.stringify({ changes, graph }), { mode: 0o600 });
      renameSync(file + '.tmp', file);
      state = { changes, graph };
      saveError = undefined;
    } catch { saveError = 'Cannot save dashboard history'; }
  }
  const graphRead = shared(async () => {
    await service.ready();
    const graph = {source:'Athena', nodes:trees.read('gtd').nodes};
    const previous = state.graph;
    if (!previous) record('Loaded ' + graph.nodes.length + ' GTD items from Athena', graph.nodes);
    else if (JSON.stringify(previous) !== JSON.stringify(graph.nodes)) {
      const before = new Map(previous.map(node => [node.id, JSON.stringify(node)]));
      let added = 0, edited = 0;
      for (const node of graph.nodes) {
        if (!before.has(node.id)) added++;
        else if (before.get(node.id) !== JSON.stringify(node)) edited++;
        before.delete(node.id);
      }
      record(added || edited || before.size
        ? `GTD changed: ${added} added, ${edited} edited, ${before.size} removed`
        : 'GTD item order changed', graph.nodes);
    }
    return graph;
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
    } finally { checkedAt = new Date().toISOString(); }
    return checks;
  });
  async function snapshot(refresh = false) {
    const errors = [];
    if (refresh) await round();
    let graph = await graphRead().catch(() => {
      errors.push('Could not read the current GTD graph from Athena');
      return { source:'Athena', nodes:[] };
    });
    const connections = [{ name: 'Athena', status: errors.length ? 'Graph unavailable' : 'Graph loaded' }, ...checks.map(check => check.name === 'Echo'
      ? {...check,checkedAt,minutes:echoMinutes,help} : check)];
    if (readCalendar) {
      try {
        const { entries } = await readCalendar();
        const ids = new Set(graph.nodes.map(node => node.id));
        const calendar = entries.map(entry => ({
          id: 'chronos/' + entry.id, type: 'calendar', state: entry.kind,
          title: [entry.when || entry.start, entry.title].filter(Boolean).join(' — '),
          parent: ids.has(entry.assignments?.athena) ? entry.assignments.athena : null
        }));
        // The dashboard history tracks Athena's own tree. Dates are read live.
        graph = {...graph, nodes:[...graph.nodes, ...calendar]};
        connections.push({name:'Chronos',status:'Calendar loaded'});
      } catch {
        errors.push('Could not read the current calendar from Chronos');
      }
    }
    errors.push(...roundErrors);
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
    return { graph, instructions, connections, settingsUrl, changes: state.changes, errors };
  }
  return { read: () => snapshot(), refresh: shared(() => snapshot(true)), round };
}
