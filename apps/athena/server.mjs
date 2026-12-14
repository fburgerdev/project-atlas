import {workspaceTools} from '../workspace-tools.mjs';
import {guidedReview} from '../agent-guide.mjs';
import { consumer, consumers } from '../echo-consumers.mjs';
import os from 'node:os';
import path from 'node:path';
import { waitingServer } from './lib/http.mjs';
import { gtdOwner } from './lib/gtd-owner.mjs';
import { echoClient,withReviewTools } from './lib/echo-client.mjs';
import { hermesWaiting } from './lib/hermes-waiting.mjs';
import { treeStore, workflowDirectory } from './lib/tree.mjs';
import { dashboardService } from './lib/dashboard.mjs';
import { reviewJSON } from '../model-provider.mjs';
import { createInspector } from '../../packages/lib-ui/inspector-server.mjs';
import { catalog, dataChildren, observedFetch } from './lib/inspector.mjs';
import { workCalendar } from './lib/calendar.mjs';
import { compactImport } from './lib/gtd-storage.mjs';
import { readGtdGraph } from './lib/gtd-graph.mjs';

const env = process.env;
async function get(base, route, headers) {
  const res = await fetchPeer(new URL(route, base), { headers, redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(route + ' returned HTTP ' + res.status);
  return res.json();
}
const dir = env.ATHENA_DATA || env.ATLAS_APP_DATA || path.join(os.homedir(), '.local', 'share', 'athena');
const inspector = createInspector({ catalog, directory:dir, children:parent=>dataChildren(trees,service,parent) });
const stop = new AbortController(), deadline = new AbortController();
const fetchPeer = observedFetch(inspector,(url,options={})=>fetch(url,{
  ...options, signal:options.signal ? AbortSignal.any([options.signal,deadline.signal]) : deadline.signal,
}));
const model = guidedReview('athena',dir,(instructions,data,format)=>
  inspector.outgoing('assess',()=>reviewJSON(instructions,data,format,{signal:deadline.signal})));
const trees = treeStore(path.join(dir, 'trees'), workflowDirectory(dir, env.ATHENA_WORKFLOWS),env.ATLAS_GUIDE_ROOT);
const atlasUrl = env.ATLAS_URL && env.ATLAS_URL !== 'off' ? env.ATLAS_URL : 'http://127.0.0.1:' + (env.ATLAS_PORT || 4700);
const mnemo = env.MNEMO_URL || 'http://127.0.0.1:4730';
const echo = echoClient({ sources: consumers.athena.sources, get, atlas:atlasUrl, mnemo, model });
// A bootstrap Hub may have the Mnemo checkout without the query service.
// Import the local seed. Ask the Director for current context when paired.
let importGraph = () => readGtdGraph(mnemo,fetchPeer);
if (env.ATHENA_CONTEXT_VAULT && !env.MNEMO_URL) {
  const { localSources } = await import('./lib/local-mnemo.mjs');
  const local = localSources(env.ATHENA_CONTEXT_VAULT);
  importGraph = local.importGraph;
  echo.context = env.ATHENA_DIRECTOR_CONTEXT !== '1' ? local.context : async (_record, query) => {
    const response = await fetchPeer(new URL('/api/athena/context',atlasUrl), {
      method:'POST', headers:{'content-type':'application/json'}, redirect:'error',
      body:JSON.stringify({query}), signal:AbortSignal.timeout(20000),
    });
    if (!response.ok) throw Error('Atlas Core context unavailable (' + response.status + ')');
    const {results} = await response.json();
    if (!Array.isArray(results)) throw Error('Invalid Atlas Core context');
    return results;
  };
}
const pollHermes = hermesWaiting({trees, endpoint:env.HERMES_URL || 'http://127.0.0.1:4950',
  fetcher:fetchPeer,model,stop:stop.signal});
const calendar = workCalendar(dir,trees,model);
echo.assess=withReviewTools(echo.assess,{
  calendar:()=>calendar.read().entries,context:echo.context,questions:()=>service.work().requests
},deadline.signal);
const service = gtdOwner({ trees, ...echo, pollHermes, importGraph, stop:stop.signal });
const readCalendar=calendar.read;
const dashboard = dashboardService({ dir, trees, service, readCalendar,
  echoMinutes:Number(env.ATHENA_INTERVAL_MINUTES ?? consumers.athena.minutes), settingsUrl: new URL('/#connections', atlasUrl).href });
const server = waitingServer({...service,calendar}, trees, dashboard, inspector);
const scheduled=workspaceTools({review_work_mail:dashboard.round},()=>deadline.signal.throwIfAborted());
const automatic = consumer('athena', dir, async () => {
  const checks = await scheduled.call('review_work_mail');
  try { await compactImport(trees,dir,importGraph,stop.signal); }
  catch { console.warn('Athena kept the imported context because its sources or backup could not be verified.'); }
  if (checks.some(check => check.name === 'Echo' && check.status === 'Check failed')) throw Error('Echo check failed');
  return trees.read('gtd').echo?.cursor;
});
let draining = false, timer, activeRound;
async function round() {
  activeRound = automatic().catch(error => console.error('Athena schedule:', error.message));
  await activeRound;
  if (!draining) timer = setTimeout(round, 15_000).unref();
}
async function drain() {
  if (draining) return;
  draining = true;
  clearTimeout(timer);
  // Finish one record per source, not an entire backlog. Bound a stalled
  // provider separately, leaving any uncommitted record for the next owner.
  stop.abort(Error('Athena draining'));
  const grace = setTimeout(()=>deadline.abort(),30_000).unref();
  try { await Promise.all([server.drain(), activeRound]); }
  finally { clearTimeout(grace); }
  if (process.connected) process.send({ atlas: 'drained' }, () => process.disconnect?.());
}
if (process.send) {
  process.on('message', msg => { if (msg?.atlas === 'drain') void drain(); });
  process.once('disconnect', drain);
}
server.listen(Number(env.PORT || 4760), '127.0.0.1', () => {
  if (draining) return;
  if (process.connected) process.send({ atlas: 'ready' });
  void round();
});

