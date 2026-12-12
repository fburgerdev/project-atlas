import { consumer, consumers } from '../echo-consumers.mjs';
import os from 'node:os';
import path from 'node:path';
import { waitingServer } from './lib/http.mjs';
import { gtdOwner } from './lib/gtd-owner.mjs';
import { echoClient } from './lib/echo-client.mjs';
import { hermesWaiting } from './lib/hermes-waiting.mjs';
import { treeStore, workflowDirectory } from './lib/tree.mjs';
import { dashboardService } from './lib/dashboard.mjs';
import { codex } from './lib/evidence.mjs';
import { createInspector } from '../../packages/lib-ui/inspector-server.mjs';
import { catalog, dataChildren, observedFetch } from './lib/inspector.mjs';
import { readGtdGraph } from './lib/gtd-graph.mjs';

const env = process.env;
async function get(base, route, headers) {
  const res = await fetchPeer(new URL(route, base), { headers, redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(route + ' returned HTTP ' + res.status);
  return res.json();
}
const dir = env.ATHENA_DATA || env.ATLAS_APP_DATA || path.join(os.homedir(), '.local', 'share', 'athena');
const inspector = createInspector({ catalog, directory:dir, children:parent=>dataChildren(trees,service,parent) });
const fetchPeer = observedFetch(inspector);
const trees = treeStore(path.join(dir, 'trees'), workflowDirectory(dir, env.ATHENA_WORKFLOWS));
const atlasUrl = env.ATLAS_URL && env.ATLAS_URL !== 'off' ? env.ATLAS_URL : 'http://127.0.0.1:' + (env.ATLAS_PORT || 4700);
const mnemo = env.MNEMO_URL || 'http://127.0.0.1:4730';
const echo = echoClient({ sources: consumers.athena.sources, get, atlas:atlasUrl, mnemo,
  model:(instructions,data)=>inspector.outgoing('assess',()=>codex(instructions,data)) });
// A bootstrap Hub already has the data checkout. It may have no local
// Mnemo process when Athena needs context for an ambiguous message.
if (env.ATHENA_CONTEXT_VAULT && !env.MNEMO_URL) {
  const {createVault} = await import('../mnemo/lib/vault.mjs');
  const vault = createVault(env.ATHENA_CONTEXT_VAULT);
  echo.context = async (_record,query) => {
    vault.refresh();
    return vault.search(query,{layers:['Core'],limit:5});
  };
}
const pollHermes = hermesWaiting({trees, endpoint:env.HERMES_URL || 'http://127.0.0.1:4950',
  fetcher:fetchPeer,model:(instructions,data)=>inspector.outgoing('assess',()=>codex(instructions,data))});
const service = gtdOwner({ trees, ...echo, pollHermes, importGraph:() => readGtdGraph(mnemo,fetchPeer) });
async function readCalendar() {
  const base = env.CHRONOS_URL || (await get(atlasUrl, '/api/discovery/chronos')).url;
  return get(base.replace(/\/?$/, '/'), 'api/entries');
}
const dashboard = dashboardService({ dir, trees, service, readCalendar,
  echoMinutes:Number(env.ATHENA_INTERVAL_MINUTES ?? consumers.athena.minutes), settingsUrl: new URL('/#connections', atlasUrl).href });
const server = waitingServer(service, trees, dashboard, inspector);
const automatic = consumer('athena', dir, async () => {
  const checks = await dashboard.round();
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
  await Promise.all([server.drain(), activeRound]);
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

