import os from 'node:os';
import path from 'node:path';
import { waitingServer } from './lib/http.mjs';
import { waitingService } from './lib/waiting.mjs';
import { treeStore, workflowDirectory } from './lib/tree.mjs';
import { dashboardService } from './lib/dashboard.mjs';
import { codex, createEvidence } from './lib/evidence.mjs';
import { createInspector } from '../../packages/lib-ui/inspector-server.mjs';
import { catalog, dataChildren, observedFetch } from './lib/inspector.mjs';
import { readGtdGraph } from './lib/gtd-graph.mjs';

import { hermesHeaders } from './lib/hermes-headers.mjs';

const env = process.env;
const hermes = env.HERMES_URL || 'http://127.0.0.1:4950';
async function get(base, route, headers) {
  const res = await fetchPeer(new URL(route, base), { headers, redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(route + ' returned HTTP ' + res.status);
  return res.json();
}
const dir = env.ATHENA_DATA || env.ATLAS_APP_DATA || path.join(os.homedir(), '.local', 'share', 'athena');
const inspector = createInspector({ catalog, directory:dir, children:parent=>dataChildren(trees,service,parent) });
const fetchPeer = observedFetch(inspector);
const { assessMessage, assessAnswer } = createEvidence({
  fetcher:fetchPeer,
  model:(instructions,data)=>inspector.outgoing('assess',()=>codex(instructions,data)),
});
const service = waitingService({
  dir,
  note: () => get(env.MNEMO_URL || 'http://127.0.0.1:4730', '/api/note?path=Core/Waiting%20For.md'),
  changes: (since, gmailSince) => get(hermes, '/api/mail/changes?' + new URLSearchParams({ since, gmailSince }), hermesHeaders(hermes)),
  answers: () => get(env.HESTIA_URL || 'http://127.0.0.1:4317', '/api/clarifications/answers?source=athena'),
  assessMessage, assessAnswer,
});
const trees = treeStore(path.join(dir, 'trees'), workflowDirectory(dir, env.ATHENA_WORKFLOWS));
const atlasUrl = env.ATLAS_URL && env.ATLAS_URL !== 'off' ? env.ATLAS_URL : 'http://127.0.0.1:' + (env.ATLAS_PORT || 4700);
const dashboard = dashboardService({ dir, trees, service, mnemoUrl: env.MNEMO_URL || 'http://127.0.0.1:4730',
  readGraph:base=>readGtdGraph(base,fetchPeer), settingsUrl: new URL('/#connections', atlasUrl).href });
const server = waitingServer(service, trees, dashboard, inspector);
let draining = false, timer, activeRound;
async function round() {
  activeRound = dashboard.round();
  await activeRound;
  if (!draining) timer = setTimeout(round, 3 * 60_000).unref();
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

