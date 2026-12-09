import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Manual and scheduled callers join the same run, including its answer pass.
function shared(task) {
  let running;
  return () => running ??= Promise.resolve().then(task).finally(() => { running = undefined; });
}

export function dashboardService({ dir, service, trees, mnemoUrl, settingsUrl,
  readGraph = async base => (await import('./gtd-graph.mjs')).readGtdGraph(base),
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
    const graph = await readGraph(mnemoUrl);
    if (graph?.source !== 'Mnemo' || !Array.isArray(graph.nodes)) throw new Error('Invalid graph response');
    const previous = state.graph;
    if (!previous) record('Loaded ' + graph.nodes.length + ' GTD items from Mnemo', graph.nodes);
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
  let checks = [
    { name: 'Hermes feed', status: 'Not checked yet' },
    { name: 'Hestia answers', status: 'Not checked yet' },
  ];
  let roundErrors = [];
  const round = shared(async () => {
    const results = [], errors = [];
    for (const [name, method] of [['Hermes feed', 'poll'], ['Hestia answers', 'pullAnswers']]) {
      try {
        await service[method]();
        results.push({ name, status: 'Last check succeeded' });
      } catch (error) {
        console.error(method === 'poll' ? 'Athena feed:' : 'Athena answers:', error.message);
        results.push({ name, status: 'Check failed' });
        errors.push(name + ' check failed');
      }
    }
    checks = results;
    roundErrors = errors;
  });
  async function snapshot(refresh = false) {
    const errors = [];
    const [graph] = await Promise.all([
      graphRead().catch(() => {
        errors.push('Could not read the current GTD graph from Mnemo');
        return { source: 'Mnemo', nodes: [] };
      }),
      refresh ? round() : undefined,
    ]);
    const connections = [{ name: 'Mnemo', status: errors.length ? 'Graph unavailable' : 'Graph loaded' }, ...checks];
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
