// Atlas server: serves the UI on 127.0.0.1 and gathers live state from the machine.
// No dependencies. Live sources: `tailscale status --json` (devices), `gh` (repos, login),
// HTTP probes of each install's URL. lib-ui is served from its copy in lib-ui/; once Atlas has started, lib-ui/sync.mjs takes a newer one from GitHub.
// The registry (what Florian records: apps, installs, connections, places) lives in the data-atlas repo (datarepo.mjs).
// Installing an app on a Linux device runs a script there over SSH (deploy-script.mjs).
// On the server (config.json in the data folder: dataHome, run, repo), Atlas is also the data home
// (datahome.mjs: one clone of data-project-atlas, a checkpoint every 15 minutes, one commit a day) and runs
// the Project Atlas apps from the project-atlas clone, deploying what is merged into main (runner.mjs).

import http from 'node:http';
import { repositoryLocations } from './repo-locations.mjs';
import { workspaceModel } from './workspace-model.mjs';
import { chatgptConnections, assignedChatGPT } from './chatgpt-connections.mjs';
import { Readable } from 'node:stream';
import { createDirector } from './director.mjs';
import { inactiveDirector, hestiaMovedToTarget, verifyDirectorService, verifyLyraService } from './director-readiness.mjs';
import { createAppIntegration } from './app-integration.mjs';
import { appRouting } from './app-routing.mjs';
import { appOwnerLedger, initialAppOwners } from './app-ownership.mjs';
import { createDirectorTransport } from './director-transport.mjs';
import { execFile, spawn } from 'node:child_process';
import { promises as fs, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, openSync, fsyncSync, closeSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validRegistry, installKey } from './public/model.js';
import { collectInstances, inspectService, serviceUrl, withWorkers } from './running.mjs';
import { createStore } from './datarepo.mjs';
import { reconcileCatalogue } from './catalogue.mjs';
import { createDataHome } from './datahome.mjs';
import { publishEcho, publishedEcho, echoRevision } from './echo-publish.mjs';
import { readEchoChanges } from './echo-diff.mjs';
import { watchEchoSources } from './echo-watch.mjs';
import { createVault } from '../mnemo/lib/vault.mjs';
import { createEchoJob, renderDataHomeEcho } from '../mnemo/lib/echo-run.mjs';
import { createRunner, envFor, localAppManifest, resolveBrain, RESTART_CODE } from './runner.mjs';
import { validManifest, atlasServiceRecipe, stageRunnerInstall, installScript, uninstallScript, parseLine } from './deploy-script.mjs';
import { createSecrets, findIdentity } from './secrets.mjs';
import { appRuntimeFolder } from './app-runtime.mjs';
import { createLibUi } from './lib-ui/sync.mjs';

import { kindOf, secretPath, validSecret, deviceFile, deviceIndex, handoverScript, googleAuthUrl, GOOGLE_TOKEN_URI } from './connections.mjs';
import os from 'node:os';
import { createGmailAccess, gmailAccessRoute } from './gmail-access.mjs';
import { discoveryRoute, localDirectory } from './discovery.mjs';
import { hubEndpoint, locateHub, publishedServices, publishService, validMount, sameAccountLogin } from './peer-routes.mjs';
import { pairCredential, privatePairing, routeProof } from './peer-pairing.mjs';
import { githubCredentialEnvironment, provisionPeerRuntime, repositoryName } from './peer-provision.mjs';
import { createTransferCoordinator, transferAdapters } from './transfer-coordinator.mjs';
import { contractFor, transferApps, supervised, supportsTransferData } from './transfer-contracts.mjs';
import { appRelays, bridgeSocket, forwardToWorker } from './app-relay.mjs';
import { desktopHestia, hestiaHandover } from './hestia-handover.mjs';
import { createTransferData } from './transfer-data.mjs';
import { createLyraIntegration } from './lyra-integration.mjs';
import { inspectStandaloneLyra, adoptLyraPair, verifyAdoptionPair, auditLyraParticipation } from './lyra-adoption.mjs';
import { verifyLyraWriteAccess } from './lyra-shared.mjs';
import { startup, profileStartup } from './instance-boot.mjs';
import { provisionInstance, instanceTarget } from './instance-peer.mjs';
import { sshTransfer } from './transfer-ssh.mjs';
import { sealGoogle, acceptGoogle } from './hestia-google.mjs';
import { VAULT_LIMIT, acceptVault, exportVault } from './vault-transfer.mjs';
import { inspectLegacyService } from './legacy-service.mjs';
import { assertPortFree, localUnitFile } from './transfer-lifecycle.mjs';
import { privateRequest } from './client/private-request.mjs';
import { createLeases, leaseRoute } from './leases.mjs';
import { expandEnv, buildDesktop, isRunning, desktopPlan } from './desktop.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.ATLAS_PORT || 4700);
const DATA = path.resolve(process.env.ATLAS_DATA || path.join(process.env.LOCALAPPDATA || path.join(process.env.HOME || ROOT, '.local', 'share'), 'atlas'));
const LIB_UI = process.env.ATLAS_LIB_UI || 'fburgerdev/project-atlas';
const CONNECTIONS = process.env.ATLAS_CONNECTIONS_DIR || path.join(os.homedir(), '.config', 'atlas', 'connections');
const gmailAccessOptions = {
  connections: CONNECTIONS,
  directory: process.env.ATLAS_GMAIL_ACCESS_DIR || path.join(os.homedir(), '.config', 'atlas', 'gmail-access'),
};
let gmailAccess;
try { gmailAccess = createGmailAccess(gmailAccessOptions); }
catch { console.error('Atlas Gmail access unavailable. Check the local handover and private Gmail access directory.'); }
const LIB_UI_DIR = process.env.ATLAS_LIB_UI_DIR ?? (process.env.ATLAS_LIB_UI ? '' : 'packages/lib-ui');
// No default repo any more: data-atlas is read only (07-12-2026); without a data home Atlas works on a local file.
const DATA_REPO = process.env.ATLAS_DATA_REPO ?? '';
const MANIFEST_REF = process.env.ATLAS_MANIFEST_REF || '';

mkdirSync(DATA, { recursive: true });

const log = (...a) => console.log(new Date().toISOString(), ...a);

// This machine's role, from <data>/config.json (no file: Atlas as before, nothing run, no data home).
//   { "dataHome": "fburgerdev/data-project-atlas", "repo": "C:/Users/…/project-atlas",
//     "run": ["chronos", "hermes", "lyra"], "brain": "mnemo" }
// "brain" is "mnemo" (the brain's copy in the data home, <data home>/apps/mnemo) or a folder; without
// it, Hestia's old clone of fburgerdev/brain. ATLAS_DATA_HOME, ATLAS_PROJECT_REPO, ATLAS_RUN (comma
// list) and ATLAS_BRAIN override it.
const CONFIG = (() => { try { return JSON.parse(readFileSync(path.join(DATA, 'config.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; return {}; } })();
const instance = CONFIG.instance;
// A paired installation retains its device IDs and existing service. Its
// display name must never replace a Director journal identity.
const workspace = instance || CONFIG.workspaceName;
const preparedApps = new Set(CONFIG.prepared || []);
if (instance || process.env.ATLAS_INSTANCE) {
  if (!instance || process.env.ATLAS_INSTANCE !== instance || CONFIG.ports?.atlas !== PORT ||
      !CONFIG.echoRepo || !CONFIG.dataHome || !CONFIG.appRepo || path.resolve(CONFIG.repo,'apps/atlas') !== ROOT)
    throw Error('Invalid Atlas instance configuration. Use the instance launcher.');
  for (const [name, port] of Object.entries(CONFIG.ports))
    process.env[name.toUpperCase() + '_URL'] = 'http://127.0.0.1:' + port;
  Object.assign(process.env, {
    TALOS_HESTIA_URL: process.env.HESTIA_URL,
    APP_AI_DATA_REPO: '', APP_AI_VAULT: 'atlas', APP_AI_VAULT_ATLAS: process.env.ATLAS_URL,
    APP_AI_VAULT_REPO: path.isAbsolute(CONFIG.dataHome) ? CONFIG.dataHome : 'https://github.com/' + CONFIG.dataHome + '.git',
    APP_AI_VAULT_PREFIX: 'apps/mnemo', APP_AI_VAULT_PUBLISH: 'atlas',
    APP_AI_VAULT_DIR: path.join(DATA,'hestia','mnemo'),
    MNEMO_DATA: path.join(DATA,'mnemo'), KTESIOS_DATA: path.join(DATA,'ktesios'),
  });
}
if (CONFIG.bootstrapGitHubCli) Object.assign(process.env,githubCredentialEnvironment(process.env));
// The single-writer journal keeps its original instance name. Handovers
// use the physical Tailscale device, pinned on first setup.
const directorDevice = instance ?? CONFIG.director?.device ?? CONFIG.handoverDevice ?? os.hostname().toLowerCase().replace(/[^a-z0-9-]/g,'-');
const directorPeers = Array.isArray(CONFIG.director?.peers) ? CONFIG.director.peers : [];
const pairedMarker = path.join(DATA,'director-paired');
const previouslyPaired = existsSync(pairedMarker);
const directorFile = path.join(DATA, 'director.json');
process.env.ATLAS_DIRECTOR_FILE = directorFile;
const configuredHome = process.env.ATLAS_DATA_HOME ?? CONFIG.dataHome ?? '';
const migrated = CONFIG.appRepo === 'meet-project-atlas/project-atlas';
const HOME_REPO = migrated && configuredHome === 'fburgerdev/data-project-atlas'
  ? 'fburgerdev/project-atlas-data' : configuredHome;
function initializeDirector() {
  const legacyPeers = Object.keys(CONFIG.handoverPeers || {}).length > 0;
  const checkpointedOwners = existsSync(path.join(HOME_DIR,'apps','atlas','app-owners.json'));
  const paired = previouslyPaired || directorPeers.length > 0 || legacyPeers || checkpointedOwners;
  const inactive = reason => inactiveDirector(directorDevice,directorPeers,paired,reason);
  if (CONFIG.bootstrapStandby && !directorPeers.length)
    return inactive('Data-home writes remain on the existing Managing Director');
  if (!directorPeers.length && (paired || CONFIG.director))
    return inactive('Explicit director pairing and an initial owner are required');
  if ((previouslyPaired || (checkpointedOwners && (!directorPeers.length || CONFIG.director?.initialDirector === directorDevice))) && !existsSync(directorFile))
    return inactive('Paired director journal is missing. Restore the device journal before assuming authority.');
  const unavailable = 'A configured and ready data home is required';
  if (!directorPeers.length && !home?.status.ready) return inactive(unavailable);
  if (directorPeers.length) {
    try { writeFileSync(pairedMarker, '', {flag:'wx', mode:0o600, flush:true}); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (process.platform !== 'win32') {
      const dir = openSync(DATA,'r');
      try { fsyncSync(dir); } finally { closeSync(dir); }
    }
  }
  try {
    const authority = createDirector({
      bootstrapReady: Boolean(home?.status.ready),
      file: directorFile, device: directorDevice, peers: directorPeers,
      initialDirector: CONFIG.director ? CONFIG.director.initialDirector : directorDevice,
      request: (...args) => directorTransport.request(...args), contract: HOME_REPO,
      ready: async () => {
        await directorReady();
        await verifyDirectorService({root:ROOT,run,unit:CONFIG.director?.serviceUnit});
        await home.targetReady();
        return true;
      },
      checkpoint: async () => { await directorReady(); return home.directorCheckpoint(); },
      apply: point => home.acceptCheckpoint(point),
    });
    return home?.status.ready ? authority : inactive(unavailable);
  } catch (error) { return inactive(error.message); }
}
const HOME_DIR = path.join(DATA, 'data-project-atlas');
const PROJECT_REPO = process.env.ATLAS_PROJECT_REPO || CONFIG.repo || '';
const RUN = (process.env.ATLAS_RUN ?? (CONFIG.run || []).join(',')).split(',').map((x) => x.trim()).filter(Boolean);
const lyraFile = path.join(DATA, 'lyra-peer.json');
let lyraManaged = Boolean(CONFIG.lyraPeer || directorPeers.length || previouslyPaired ||
  Object.keys(CONFIG.handoverPeers || {}).length || existsSync(lyraFile) || existsSync(path.join(DATA, 'peer-paired')));
if (CONFIG.lyraPeer) writeFileSync(path.join(DATA, 'peer-paired'), '', { mode: 0o600, flush: true });
const lyraRuntime = path.join(HOME_DIR, 'apps', 'lyra');
const BRAIN_AT = resolveBrain({
  env: process.env.ATLAS_BRAIN, config: CONFIG.brain ?? (CONFIG.bootstrapStandby ? 'mnemo' : undefined), homeDir: HOME_REPO ? HOME_DIR : '',
  fallback: path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'app-ai', 'brain'),
});
const BRAIN = BRAIN_AT.dir;
if (BRAIN_AT.mnemo && !BRAIN) log('brain: "mnemo" needs a data home (dataHome in config.json); the apps get no brain');

// Apps whose data folder stays where it is and is copied into apps/<app> before each checkpoint
// (mirror.mjs): config "mirror": { "hestia": "C:/…/app-ai" }, "mirrorExclude": { "hestia": [...] }
// (replaces the default excludes); ATLAS_MIRROR="hestia=C:/…/app-ai;…" overrides "mirror".
const MIRRORS = Object.fromEntries(Object.entries(process.env.ATLAS_MIRROR !== undefined
  ? Object.fromEntries(process.env.ATLAS_MIRROR.split(';').map((x) => x.split('=')).filter(([a, f]) => a && f).map(([a, f]) => [a.trim(), f.trim()]))
  : CONFIG.mirror || {}).map(([app, from]) => [app, { from, exclude: CONFIG.mirrorExclude?.[app] }]));
// Paired apps run outside the checkpoint checkout. Opt in only on the
// Director that should back up their portable state. A former owner must
// never overwrite that copy from an old private profile.
let currentRuntime = () => false;
const checkpoints = { ...MIRRORS };
for (const app of directorPeers.length ? CONFIG.checkpointApps || [] : []) {
  const portable = contractFor(app);
  if (!portable?.files) throw new Error('No portable files contract for ' + app);
  const from = portable.privateProfile ? (MIRRORS[app]?.from || path.join(DATA,'apps',app)) : path.join(DATA,'paired-apps',app);
  checkpoints[app] = { from, portable, exclude:MIRRORS[app]?.exclude, enabled:() => currentRuntime(app) };
}
const sqlite = await import('node:sqlite').catch(() => null);
const home = HOME_REPO ? createDataHome({ dir: HOME_DIR, repo: HOME_REPO, device: directorDevice,
  managedLyra: previouslyPaired || directorPeers.length > 0, stateFile: path.join(DATA, 'datahome.json'),
  log, sqlite, layout:true, mirrors: checkpoints, guardAllow: CONFIG.guardAllow || [] }) : null;
if (home) await home.init({standby:true}).catch(e => { home.status.error = e.message; });
let director = initializeDirector();
const active = () => director.status().active;
const scheduleShared = fn => active() && director.run(fn).catch(e => log('director:', e.message));
if (active()) {
  try { await home.init(); }
  catch (error) { director = inactiveDirector(directorDevice,directorPeers,director.status().paired,error.message); }
}
const homeReady = !!home?.status.ready;
// A bootstrap standby's data checkout is a seed. Serve subsequent Athena
// searches from the publisher's current Core without updating that checkout.
const contextRoot = path.join(HOME_DIR,'apps','mnemo');
const contextVault = createVault(contextRoot,{coreOnly:true});
const echoCache = path.join(DATA, 'echo-published.git');
const ageIdentity = findIdentity();
const locations = repositoryLocations({
  folders:{ app:PROJECT_REPO || path.resolve(ROOT,'../..'), data:HOME_DIR, echo:echoCache },
  remotes:{ app:CONFIG.appRepo, data:HOME_REPO, echo:CONFIG.echoRepo || 'fburgerdev/atlas-echo' },
  run,
});
const repoReport = async () => ({ device:directorDevice, director:active(), repos:await locations.list() });
// Read only the active writer's approved Echo export. Browser relays
// deliberately cannot use local-only export endpoints.
async function remoteEchoSource(app) {
  const transfer = transfers.records()[app];
  if (!transfer || transfer.phase === 'here' || transfer.phase === 'checking') return;
  if (transfer.phase !== 'away') throw Error('Echo is waiting for ' + app + ' handover');
  if (autoPaired(transfer.to)) return requestTransfer(transfer.to,'echo-source',{app,transfer:transfer.id});
}
// Ktesios keeps its file bytes on the serving machine. Persist only the
// approved catalogue in the director's data home.
async function updateCatalogue() {
  const row=transfers.records().ktesios;
  const snapshot=row?.phase==='away' ? await remoteEchoSource('ktesios') :
    ownsRunningApp('ktesios') ? await localEchoSource('ktesios') : null;
  if (!snapshot || transfers.records().ktesios?.id!==row?.id) return;
  const {saveCatalogue}=await import('../ktesios/catalogue.mjs');
  await home.withExclusive(()=>saveCatalogue(home.folderFor('ktesios'),snapshot));
}
const projectedOwners = ['athena','chronos','deadalus'];
async function echoProjections() {
  await updateCatalogue().catch(()=>log('Ktesios catalogue unavailable. Keeping the last snapshot.'));

  const snapshots = {};
  for (const app of projectedOwners) {
    const row = transfers.records()[app];
    if (row?.phase === 'away' && autoPaired(row.to)) {
      snapshots[app] = await remoteEchoSource(app);
      if (transfers.records()[app]?.id !== row.id) throw Error('Echo owner changed during publication');
    } else if (row && !['here','away','checking'].includes(row.phase)) throw Error('Echo waiting for ' + app);
    else if (directorPeers.length && ownsRunningApp(app)) snapshots[app] = await localEchoSource(app);
  }
  return snapshots;
}
async function localEchoSource(app) {
  if (app==='ktesios') {
    const {catalogue}=await import('../ktesios/catalogue.mjs');
    return catalogue(process.env.KTESIOS_DATA || path.join(os.homedir(),'.local','share','ktesios'),directorDevice);
  }
  if (projectedOwners.includes(app) && (CONFIG.bootstrapStandby || directorPeers.length)) {
    const {ownerProjection} = await import('../mnemo/lib/echo-sources.mjs');
    return ownerProjection(DATA,app,{paired:!!directorPeers.length});
  }
  if (app === 'hermes') {
    const {publishedChats} = await import('../mnemo/lib/echo-sources/hermes.mjs');
    const {reader} = await import('../mnemo/lib/echo-sources/io.mjs');
    const dir = appRuntimeFolder(DATA,app,runnerDataDir,{seed:false});
    const {publishedMail}=await import('../hermes/lib/correspondence.mjs');
    const io=reader(dir);
    return {...publishedChats(await io.json('messages.json')),mail:await publishedMail(io)};
  }
  if (app !== 'hestia') throw Error('Unknown Echo source');
  const port = runner.list().find(row => row.name === app)?.port;
  if (!port) throw Error('Missing local Hestia server');
  const response = await fetch('http://127.0.0.1:' + port + '/api/echo/export',
    {redirect:'error',signal:AbortSignal.timeout(90000)});
  if (!response.ok) throw Error('Hestia export failed. Check vault redaction on the owner.');
  return response.json();
}
async function echoOwnerRequest(app, endpoint, payload) {
  const remote = await remoteEchoSource(app);
  if (remote) return remote;
  if (ownsRunningApp(app)) return localEchoSource(app);
  const directory = appIntegration ? (await appIntegration.routes.directory()).apps :
    localDirectory(await routingRegistry(), await localDevice(), server.address().port, transfers.records(), peerServices);
  if (!directory[app]) throw new Error('Echo cannot reach the registered ' + app + ' owner');
  const base = directory[app].replace(/\/$/, '') + '/';
  const response = await fetch(new URL(endpoint, base), { method: payload ? 'POST' : 'GET',
    headers: payload ? { 'Content-Type': 'application/json' } : {},
    body: payload && JSON.stringify(payload), redirect: 'error', signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error('Echo ' + app + ' owner returned HTTP ' + response.status);
  return payload ? response.body?.cancel() : response.json();
}
const echo = homeReady ? createEchoJob({
  stateFile: path.join(home.folderFor('atlas'), 'echo-job.json'),
  enabled: active,
  epoch: () => director.status().epoch,
  publish: () => director.run(() => publishEcho(async output => renderDataHomeEcho(home.dir, output,
    instance && !runner.has('hestia') && !existsSync(path.join(HOME_DIR,'apps/hestia'))
      ? undefined : () => echoOwnerRequest('hestia', 'api/echo/export'),
    await remoteEchoSource('hermes') ?? (ownsRunningApp('hermes') ? await localEchoSource('hermes') : undefined),
    await echoProjections()), { cacheDir: echoCache, repo: CONFIG.echoRepo })),
  intervalMinutes: process.env.ATLAS_ECHO_INTERVAL_MINUTES ?? CONFIG.echoIntervalMinutes ?? 2,
  log,
}) : null;
// On a bootstrap Hub the publisher remains on the original device.
const stopHubWatch = CONFIG.bootstrapStandby && !directorPeers.length ? watchEchoSources(DATA, () => {
  const app = ['hermes',...projectedOwners].find(name => ownsRunningApp(name) && transfers.records()[name]?.phase === 'here');
  if (app) requestTransfer(CONFIG.bootstrapStandby,'echo-dirty',{app,transfer:transfers.records()[app].id})
    .catch(error => log('Echo change notification:',error.message));
}, log) : null;
if (directorPeers.length) mkdirSync(path.join(DATA,'paired-apps'), {recursive:true,mode:0o700});
const stopPairedWatch = directorPeers.length && echo ? watchEchoSources(DATA, () => {
  if (active()) echo.changed();
}, log, {paired:true}) : null;
const stopEchoWatch = echo ? watchEchoSources(home.dir, () => { if (active()) echo.changed(); }, log) : null;
// With a data home Atlas's own files live in its folder there; if the home could not be set up, a
// local file (never the old data-atlas repo, which stays untouched once a data home is configured).
const store = createStore({
  dataDir: DATA, repo: home ? '' : DATA_REPO, seedFile: path.join(ROOT, 'seed', 'registry.json'), log,
  folder: homeReady ? home.folderFor('atlas') : null,
});

// Never infer a private file owner from a display name or a request header.
// Only two machines on the same personal Tailscale account can auto-configure.
const transferredEnv = new Map();
async function prepareAccess(name, peer) {
  const variable = name === 'athena' ? 'ATHENA_OWNER_LOGIN' : contractFor(name)?.loginEnv;
  if (variable && !process.env[variable]) {
    const status = await run('tailscale',['status','--json']);
    const login = status.ok && sameAccountLogin(JSON.parse(status.out),peer);
    if (!login && ['athena','agora'].includes(name)) return; // Local dashboard only on unverified networks.
    if (!login) throw new Error('Set ' + variable + ' on the destination to allow private access');
    transferredEnv.set(name, { [variable]: login });
  }
  if (name === 'chronos' && !process.env.CHRONOS_PUBLIC_ORIGIN) {
    const routes = await localRouteReport(peer).catch(() => null);
    const url = routes?.services.chronos || (autoPaired(peer) && routes?.services.atlas);
    if (url) transferredEnv.set(name,{ CHRONOS_PUBLIC_ORIGIN:new URL(url).origin });
  }
}

const model = workspaceModel({ data:DATA, director, owner:currentDirector,
  authority:path.join(homeReady ? home.folderFor('atlas') : DATA, 'workspace-model.json'),
  request:(...args) => directorTransport.request(...args) });
const codexProfiles = path.join(DATA,'chatgpt-profiles');
const codexPolicyEnabled = () => active() || directorPeers.length || CONFIG.bootstrapStandby ||
  (!director.status().paired && !CONFIG.director);
const chatgpt = chatgptConnections({
  file:path.join(homeReady ? home.folderFor('atlas') : DATA,'chatgpt-connections.json'),
  profiles:codexProfiles,
  hestiaDir:PROJECT_REPO && path.join(PROJECT_REPO,'apps','hestia'),
  installCodex:() => runner?.installDependencies('hestia'),
  director,
  localOnly:!home && !director.status().paired && !CONFIG.director && !CONFIG.bootstrapStandby,
  owner:async () => CONFIG.bootstrapStandby && !directorPeers.length ? CONFIG.bootstrapStandby : await currentDirector(),
  request:(peer,change) => {
    if (!peer || peer === directorDevice) throw Error('ChatGPT assignments need the workspace Director.');
    return directorPeers.length ? directorTransport.request(peer,'chatgpt-policy',change)
      : requestTransfer(peer,'chatgpt-policy',change);
  },
});
const chatgptPeers = () => peerIds().filter(id => directorPeers.includes(id) || autoPaired(id));
async function localChatgpt(action, id) {
  const state = await chatgpt.policy();
  if (action === 'ready') return {id:await chatgpt.requireReady(state,await localDevice())};
  return chatgpt.operate(state,action,id);
}
async function chatgptDevice(device, action, id) {
  if (!device || device === await localDevice())
    return localChatgpt(action,id);
  if (!chatgptPeers().includes(device)) throw Error('Choose a paired Atlas device.');
  return requestTransfer(device,'chatgpt-device',{action,id});
}

const runner = PROJECT_REPO ? createRunner({
  checkPort: checkWorkerPort,
  launchAllowed: async name => {
    if (name === 'lyra' && lyraManaged) {
      if (!lyra?.mayRun() || !(transfers.permitsRun(name) || activating.has(name))) return false;
      await verifyLyraService({ root: ROOT, run, unit: CONFIG.lyraPeer?.serviceUnit || CONFIG.director?.serviceUnit });
      await verifyLyraRuntime('source');
      await relays.set(name,null);
      return true;
    }
    if (home && !homeReady) return false;
    if (supportsTransferData(name) && CONFIG.bootstrapStandby && !activating.has(name) &&
        !['here','checking'].includes(transfers.records()[name]?.phase)) return false;
    if (supportsTransferData(name) && (CONFIG.director || previouslyPaired) && director.status().phase === 'inactive') return false;
    if (!(transfers.permitsRun(name) || activating.has(name)) || (appIntegration && !await appIntegration.canLaunch(name))) return false;
    const record = transfers.records()[name];
    if (record && localUnitFile(name)) return false;
    if (supervised(name)) await relays.set(name,null);
    const pair = record ? (record.to === (CONFIG.handoverDevice || directorDevice) ? record.from : record.to) : httpPeers().find(autoPaired);
    if (pair && !transferredEnv.has(name)) {
      // A restart while offline must still allow the owner to run locally.
      // Without a verified identity, the app rejects forwarded requests.
      await prepareAccess(name, pair)
        .catch(error => log('Local access only for',name,error.message));
    }
    return true;
  },
  repo: PROJECT_REPO, branch: CONFIG.appBranch, names: RUN, ports: CONFIG.ports, brain: BRAIN, log,
  dataFor: name => name === 'lyra' && lyraManaged ? lyraRuntime : runnerDataDir(name),
  runtimeEnv: name => name === 'lyra' && lyraManaged ? { ...lyra.runtimeEnv(), ATLAS_MODEL_FILE:model.file } : {
    ATLAS_MODEL_FILE:model.file,
    ...(name === 'hestia' && codexPolicyEnabled() && { ATLAS_CHATGPT_PROFILES:codexProfiles,
      ATLAS_CHATGPT_URL:'http://127.0.0.1:' + server.address().port }),
    ATLAS_GUIDE_ROOT:homeReady ? path.join(HOME_DIR,'apps') : '',
    ...(name==='hermes' && instance && homeReady && !CONFIG.bootstrapStandby && !previouslyPaired &&
      !CONFIG.director && !directorPeers.length && existsSync(path.join(DATA,'company.local.json')) && {HERMES_COMPANY:'1'}),
    ...(name==='agora' && instance && homeReady && !CONFIG.bootstrapStandby && !previouslyPaired &&
      !CONFIG.director && !directorPeers.length && existsSync(path.join(DATA,'company.local.json')) && {
        AGORA_COMPANY:path.join(DATA,'company.local.json'), AGORA_ECHO:echoCache, AGORA_HOME:HOME_DIR
      }),
    ...(migrated && {ATLAS_CODE_REPO:CONFIG.appRepo}),
    ATLAS_DEVICE_ID: CONFIG.handoverDevice || directorDevice, ...transferredEnv.get(name),
    ...(['hermes','hestia'].includes(name) && HOME_REPO && {ATLAS_RETIREMENT_HOME:HOME_DIR}),
    ...(name==='hestia' && directorPeers.length && checkpoints.hestia?.portable && {ATLAS_THREAD_RECORDS:'1'}),
    ...(!process.env.ATLAS_URL && {ATLAS_URL:'http://127.0.0.1:' + server.address().port}),
    ...(name === 'athena' && CONFIG.bootstrapStandby && BRAIN && {ATHENA_CONTEXT_VAULT:BRAIN, ATHENA_DIRECTOR_CONTEXT:!directorPeers.length ? "1" : ""}),
    ...(name === 'hestia' && !instance && HOME_REPO && {
      ...(ageIdentity && {ATLAS_AGE_IDENTITY:ageIdentity}),
      APP_AI_VAULT:'atlas', APP_AI_VAULT_ATLAS:'http://127.0.0.1:' + server.address().port,
      APP_AI_VAULT_REPO:path.isAbsolute(HOME_REPO) || HOME_REPO.startsWith('https://') ? HOME_REPO : 'https://github.com/' + HOME_REPO + '.git',
    }),
  },
  logDir: path.join(DATA, 'logs'), stateFile: path.join(DATA, 'timers.json'),
  onSelfChanged: deployment => { log('deploy: Atlas itself changed; restarting'); shutdown(RESTART_CODE, '', deployment); },
}) : null;

function runnerDataDir(name) {
  if (name === 'hestia') return instance ? path.join(DATA,'hestia') :
    path.resolve(MIRRORS.hestia?.from || dotDir() || path.join(DATA,'apps',name));
  if (contractFor(name)?.serviceOnly || (CONFIG.bootstrapStandby && supportsTransferData(name))) return path.join(DATA,'apps',name);
  return homeReady ? home.folderFor(name) : path.join(DATA,'apps',name);
}

function run(cmd, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: stdout || '', err: stderr || err?.message || '' });
    });
  });
}

/* ---------- Registry ---------- */

const shippedApps = JSON.parse(await fs.readFile(path.join(ROOT, 'seed', 'registry.json'), 'utf8')).apps;
async function currentDirector() {
  const local = director.status();
  if (local.active || directorPeers.length < 2) return local.owner;
  const reports = await Promise.allSettled(directorPeers.map(id => directorTransport.request(id,'status',{})));
  const owners = reports.flatMap((r,i) => r.status === 'fulfilled' && r.value.active && r.value.group === local.group
    && r.value.device === directorPeers[i] && r.value.owner === r.value.device && r.value.epoch >= local.epoch ? [r.value.device] : []);
  if (owners.length !== 1) throw new Error('Cannot verify current director');
  return owners[0];
}
async function readRegistry() {
  const reg = await readCatalogue();
  if (migrated) {
    for (const [old,next] of [['fburgerdev/project-atlas',CONFIG.appRepo],['fburgerdev/data-project-atlas',HOME_REPO]]) {
      if (next && reg.repoNotes?.[old]) {
        reg.repoNotes[next] ??= reg.repoNotes[old];
        delete reg.repoNotes[old];
      }
    }
    for (const app of reg.apps) {
      if (app.repo === 'fburgerdev/project-atlas') app.repo = CONFIG.appRepo;
      if (app.data?.repo === 'fburgerdev/data-project-atlas') app.data.repo = HOME_REPO;
    }
  }
  return reg;
}
async function readCatalogue() {
  if (instance) {
    const here = await selfDevice();
    const local = CONFIG.bootstrapStandby ? JSON.parse(await fs.readFile(path.join(DATA,'registry.json'),'utf8')) : await store.read();
    const reg = reconcileCatalogue(local,shippedApps);
    // A data clone can contain URLs from another machine or an older installation.
    reg.deviceSsh = {};
    reg.deviceNames = {};
    for (const app of reg.apps) {
      const name = folderOf(app);
      if (!name) { app.installs = []; continue; }
      app.repo = CONFIG.appRepo;
      const port = CONFIG.ports[name];
      app.installs = port && (name === 'atlas' || runner?.has(name))
        ? [{device:here, local:true, managed:true, port, url:'http://127.0.0.1:' + port + '/'}]
        : preparedApps.has(name) ? [{device:here,local:true,managed:true,prepared:true,port,url:''}] : [];
      for (const id of httpPeers()) {
        const running = verifiedWorkers.get(id)?.has(name);
        if (name === 'atlas' || running || peerPrepared.get(id)?.has(name))
          app.installs.push({device:id,managed:true,prepared:name !== 'atlas' && !running,url:''});
      }
    }
    return reg;
  }
  if (director.status().phase === 'inactive') {
    const local = await store.read().catch(() => JSON.parse(readFileSync(path.join(ROOT,'seed','registry.json'),'utf8')));
    return reconcileCatalogue(local,shippedApps);
  }
  return reconcileCatalogue(active() ? await store.read() : await directorTransport.request(await currentDirector(),'registry',{}), shippedApps);
}
const writeRegistry = (reg, message) => director.run(() => store.write(reg, message));

/* ---------- Installing over SSH ---------- */

// An app's atlas.json, read from its repo on GitHub (main, or ATLAS_MANIFEST_REF).
const manifestCache = new Map();
async function manifestFor(repo, dir = '') {
  const key = dir ? repo + '/' + dir : repo;
  const hit = manifestCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.value;
  const ref = MANIFEST_REF ? `?ref=${encodeURIComponent(MANIFEST_REF)}` : '';
  const r = await run('gh', ['api', `repos/${repo}/contents/${dir ? dir + '/' : ''}atlas.json${ref}`, '-H', 'Accept: application/vnd.github.raw'], 20000);
  let value;
  if (!r.ok) value = { manifest: null, error: 'no atlas.json in the repo' };
  else {
    try { const m = JSON.parse(r.out); const bad = validManifest(m); value = bad ? { manifest: null, error: bad } : { manifest: m, error: null }; }
    catch { value = { manifest: null, error: 'atlas.json is not valid JSON' }; }
  }
  manifestCache.set(key, { at: Date.now(), value });
  return value;
}

const jobs = new Map(); // id -> { id, title, state: running|done|failed, lines: [], result }

function sshRun(target, script, onLine) {
  return new Promise((resolve) => {
    const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', target, 'bash -s'], { windowsHide: true });
    let buf = '';
    const feed = (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    const timer = setTimeout(() => child.kill(), 15 * 60_000);
    child.on('close', (code) => { clearTimeout(timer); if (buf) onLine(buf); resolve(code); });
    child.on('error', (e) => { onLine('ssh: ' + e.message); });
    child.stdin.end(script.replace(/\r\n/g, '\n'));
  });
}

function startJob(title, target, script, onDone) {
  const job = { id: randomUUID().slice(0, 8), title, state: 'running', lines: [], result: null, at: new Date().toISOString() };
  jobs.set(job.id, job);
  (async () => {
    const code = await sshRun(target, script, (line) => {
      const p = parseLine(line);
      if (p.kind === 'done') job.result = p;
      else if (p.kind === 'fail') { job.error = p.text; job.lines.push('✗ ' + p.text); }
      else if (p.kind === 'step') job.lines.push('· ' + p.text);
      else if (line.trim()) job.lines.push('  ' + line);
    });
    if (job.result && code === 0) {
      try { await onDone(job.result, job); job.state = 'done'; }
      catch (e) { job.state = 'failed'; job.error = String(e.message || e); job.lines.push('✗ ' + job.error); }
    } else {
      job.state = 'failed';
      if (!job.error) { job.error = code === 255 ? `could not reach ${target} over SSH` : `stopped with code ${code}`; job.lines.push('✗ ' + job.error); }
    }
    log('job', job.id, title, job.state, job.error || '');
  })();
  return job;
}

/* ---------- Installing on this machine (the laptop, Windows too): Atlas runs the app itself ---------- */

const selfDevice = async () => CONFIG.director?.device || CONFIG.handoverDevice || (await tailscale()).devices.find((d) => d.self)?.id || instance || os.hostname().toLowerCase();
const folderOf = (app) => (app.path && /^apps\/[a-z0-9-]+$/.test(app.path) ? app.path.split('/')[1] : null);

// HTTP peers are paired in local configuration. SSH peers use Atlas's device
// mapping and require a previously trusted SSH host key.
const configuredPeers = {...CONFIG.handoverPeers};
const peerTokens = new Map(Object.values(configuredPeers)
  .filter(peer => /^ATLAS_HANDOVER_[A-Z0-9_]+$/.test(peer?.tokenEnv))
  .map(peer => [peer.tokenEnv, process.env[peer.tokenEnv]]));
for (const variable of peerTokens.keys()) delete process.env[variable]; // Do not hand Atlas peer credentials to app processes.
const peerToken = peer => peerTokens.get(peer?.tokenEnv);
const pairing = privatePairing(DATA);
const originalHttpPeers = new Set(Object.keys(configuredPeers));
function loadPair(id) {
  const record = pairing.read(id);
  if (!record || originalHttpPeers.has(id)) return;
  const tokenEnv = 'atlas-private:' + id;
  configuredPeers[id] = {url:record.url, tokenEnv};
  peerTokens.set(tokenEnv,record.token);
}
for (const id of pairing.devices()) loadPair(id);
const sshPeers = new Map();
const loopbackToken = randomUUID();
const httpPeers = () => Object.keys(configuredPeers).filter(id => {
  const peer = configuredPeers[id];
  try {
    const url = new URL(peer.url);
    const privateTransport = url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1');
    return /^[a-z0-9][a-z0-9-]*$/.test(id) && privateTransport && !url.username && !url.password
      && peerToken(peer)?.length >= 32
      && !Object.entries(configuredPeers).some(([other, value]) => other !== id && peerToken(value) === peerToken(peer));
  } catch { return false; }
});
const peerIds = () => [...new Set([...httpPeers(), ...sshPeers.keys()])].filter(id => id !== (CONFIG.handoverDevice || directorDevice));
async function verifyPeerRoute(url, options) {
  const peer = Object.keys(configuredPeers).find(id => !originalHttpPeers.has(id) &&
    options.headers.Authorization === 'Bearer '+peerToken(configuredPeers[id]));
  if (peer) {
    if (!new URL(url).href.startsWith(hubEndpoint(configuredPeers[peer].url,'api/').href))
      throw new Error('Authenticated peer request left its registered Hub route');
    const source = await selfDevice();
    const nonce = randomUUID();
    const challenge = hubEndpoint(configuredPeers[peer].url,'api/hub/identity');
    challenge.search = new URLSearchParams({source,nonce});
    const proof = await fetch(challenge,{signal:AbortSignal.timeout(3500),redirect:'error'});
    if (!proof.ok || proof.headers.get('x-atlas-route-proof') !== routeProof(peerToken(configuredPeers[peer]),source,peer,nonce)) {
      await proof.body?.cancel();
      throw new Error('Registered HTTPS route no longer proves the paired Hub identity');
    }
    await proof.body?.cancel();
  }
}
async function verifiedPeerFetch(url,options) {
  await verifyPeerRoute(url,options);
  return fetch(url,options);
}
const directorTransport = createDirectorTransport({device:directorDevice, peers:directorPeers, loopbackToken,
  fetchImpl:verifiedPeerFetch,
  httpPeer:id => httpPeers().includes(id) && {url:configuredPeers[id].url, token:peerToken(configuredPeers[id])},
  sshTarget:id => CONFIG.director?.ssh?.[id] || sshPeers.get(id)});
const manualServices = Object.fromEntries([...originalHttpPeers].map(id => [id, configuredPeers[id].services || {}]));
const peerServices = {...manualServices};
const verifiedServices = Object.create(null);
const peerPrepared = new Map();
const verifiedWorkers = new Map();
const autoPaired = id => Object.hasOwn(configuredPeers,id) && !originalHttpPeers.has(id);
// The persistent registry remains editable. Operational readers use current
// Serve reports for automatic pairs, including when a route has disappeared.
async function routingRegistry() {
  const registry = await readRegistry();
  const apps = registry.apps.map(app => {
    if (!app.installs?.some(install => autoPaired(install.device))) return app;
    const name = folderOf(app) || app.id;
    const installs = app.installs.map(install => autoPaired(install.device)
      ? {...install,url:verifiedServices[install.device]?.[name] || ''} : install);
    return {...app,installs};
  });
  return {...registry,apps};
}
const relays = appRelays({
  owner:proxyOwner, log,
  atlasPort:() => server.address()?.port,
  appId:async name => (await readRegistry()).apps.find(app=>folderOf(app)===name)?.id,
  async socketRoute(id,app) {
    const peer = configuredPeers[id];
    const url = hubEndpoint(peer.url,'api/handovers/peer/relay');
    const headers = {Authorization:'Bearer '+peerToken(peer),'X-Atlas-Device':await localDevice(),'X-Atlas-Service':app};
    await verifyPeerRoute(url,{headers});
    return {url,headers};
  },
  async request(id,options) {
    const peer = configuredPeers[id];
    return verifiedPeerFetch(hubEndpoint(peer.url,'api/handovers/peer/relay'),{
      ...options, headers:{...options.headers, Authorization:'Bearer '+peerToken(peer),'X-Atlas-Device':await localDevice()},
    });
  },
});
const relayMarker = (app,id) => path.join(DATA,'app-relays',id,app);
const relayApps = id => id && autoPaired(id) ? transferApps.filter(name => existsSync(relayMarker(name,id))) : [];
const setupState = Object.create(null);
const visibleHubs = Object.create(null);
const localDevice = selfDevice;
async function localRouteReport(peer) {
  const [network, serve] = await Promise.all([tailscale(true), run('tailscale', ['serve','status','--json'])]);
  const dns = network.devices.find(d => d.self)?.dns;
  const services = {atlas:server.address().port};
  for (const app of shippedApps) {
    const name = folderOf(app);
    if (!instance && name && name !== 'atlas') services[name] = localManifest(app)?.port;
  }
  return {device:await localDevice(), dns, ...(instance && {workspace:instance,prepared:[...preparedApps]}), relays:relayApps(peer), runtimeConfigured:Boolean(PROJECT_REPO && HOME_REPO),
    runtimeReady:Boolean(runnerReady && homeReady && (!directorPeers.length || director.status().phase !== 'inactive')),
    workers:runnerReady ? runner.names().filter(name => supportsTransferData(name) && ownsRunningApp(name)) : [],
    services:publishedServices(serve.ok ? JSON.parse(serve.out) : {}, dns, services)};
}
let publishing = Promise.resolve();
let provisioning = false;
function ensurePublished(name, peer, legacyActive = false) {
  const work = publishing.then(async () => {
    const local = await localRouteReport();
    const port = name === 'atlas' ? server.address().port : localManifest({path:'apps/'+name})?.port;
    // Automatic pairs reuse the authenticated Atlas HTTPS endpoint.
    // Never add a separate Serve listener to a private or legacy process.
    if (!supervised(name) || !autoPaired(peer)) {
      if (contractFor(name)?.privateProfile || legacyActive) throw Error(name + ' needs a paired Atlas Hub route');
      await publishService(run,local.dns,name,port,{allowSudo:!!instance && process.platform === 'linux'});
      return localRouteReport(peer);
    }
    if (!local.services.atlas) throw Error('The paired Atlas Hub route is unavailable');
    const marker = relayMarker(name,peer);
    await fs.mkdir(path.dirname(marker),{recursive:true,mode:0o700});
    await fs.writeFile(marker,'',{mode:0o600,flush:true});
    return localRouteReport(peer);
  });
  publishing = work.catch(() => {});
  return work;
}
const peerSetups = new Map();
function setupPeer(target,options) {
  if (instance && existsSync(path.join(DATA,'company.local.json'))) throw Error('Company pilot requires a standalone server');
  if (instance && !options) throw Error('Install Atlas from Devices first');
  if (!peerSetups.has(target)) peerSetups.set(target,preparePeer(target,options).finally(() => peerSetups.delete(target)));
  return peerSetups.get(target);
}
async function preparePeer(target,options) {
  if (!homeReady || !runnerReady) throw new Error('Run setup from the Atlas Hub with the ready runner and shared data home');
  if (typeof target !== 'string' || !/^[a-z0-9][a-z0-9-]{0,80}$/.test(target) || target in Object.prototype)
    throw new Error('Invalid peer device');
  if (originalHttpPeers.has(target) && !httpPeers().includes(target))
    throw new Error('Existing peer configuration requires its original credential');
  if (!instance && httpPeers().includes(target)) {
    let verified = false;
    try { verified = (await discoverPeerRoutes(target)).runtimeReady; }
    catch (error) { if (originalHttpPeers.has(target)) throw error; }
    if (verified) return completePeerSetup(target);
  }
  const network = await tailscale(true);
  const remote = network.devices.find(d => d.id === target && d.online && !d.self);
  if (!remote?.dns) throw new Error('Peer is offline or missing its Tailscale DNS name');
  const source = network.devices.find(d => d.self);
  if (instance) {
    if (!active() || CONFIG.bootstrapStandby || !network.running || !source?.dns ||
        remote.nodeId !== options.nodeId || options.instance !== instance ||
        CONFIG.handoverDevice && CONFIG.handoverDevice !== source.id)
      throw Error('Check the workspace owner and Tailscale device identity, then refresh Devices');
    instanceTarget(target,options.user);
    if (!source.nodeId || !remote.nodeId || remote.os?.toLowerCase() !== 'linux') throw Error('Choose a Linux device with a Tailscale identity');
    const previous = CONFIG.instancePeers?.[target];
    if (previous && (previous.nodeId !== remote.nodeId || previous.user !== options.user))
      throw Error('The saved Tailscale device or SSH account has changed. Check the original pairing before trying again.');
  }
  const local = await ensurePublished('atlas');
  if (!local.services.atlas) throw new Error('Local Hub needs a private Tailscale HTTPS route');
  const registry = instance ? {} : await readRegistry().catch(() => store.read()).catch(() => ({}));
  const named = instance && await provisionInstance({local:source,remote,user:options.user,config:CONFIG,data:DATA,crypt:transferSecrets,
    beforeGrant() {
      if (CONFIG.instancePeers?.[target]) return;
      const file = path.join(DATA,'config.json');
      const current = JSON.parse(readFileSync(file,'utf8'));
      current.handoverDevice = source.id;
      current.instancePeers = {...current.instancePeers,[target]:{nodeId:remote.nodeId,user:options.user}};
      const tmp = file+'.'+randomUUID();
      writeFileSync(tmp,JSON.stringify(current,null,2),{flag:'wx',mode:0o600,flush:true});
      renameSync(tmp,file);
      CONFIG.handoverDevice = source.id;
      CONFIG.instancePeers = current.instancePeers;
    }
  });
  const ssh = named?.host || registry.deviceSsh?.[target] || CONFIG.director?.ssh?.[target] || sshPeers.get(target) ||
    (target === 'hub' ? 'flo@hub' : remote.dns);
  const claim = {target,dns:remote.dns,source:local.services.atlas,...(named && {workspace:named.claim})};
  const identify = () => sshTransfer(ssh,local.device,'identify',claim);
  let identity;
  if (named) {
    const until = Date.now()+60000;
    let last;
    do {
      try { identity = await identify(); } catch (error) { last = error.message; }
      if (identity?.runtimeReady) break;
      await new Promise(resolve=>setTimeout(resolve,1000));
    } while (Date.now() < until);
    if (!identity?.runtimeReady) throw Error('Hub installed. Waiting for the workspace service. '+(last || 'Retry setup.'));
  } else identity = await identify();
  if (identity.device !== target || identity.dns !== remote.dns || typeof identity.instance !== 'string')
    throw new Error('Remote Hub identity disagrees');
  if (!identity.runtimeConfigured) {
    repositoryName(HOME_REPO);
    const challenge = randomUUID();
    const contract = {home:HOME_REPO,transfer:CONFIG.handoverRepo || HOME_REPO,
      sealed:await secrets.encrypt({bootstrap:challenge,source:local.device,device:target,recipient:secrets.state.recipient})};
    if (directorPeers.includes(target)) {
      const current = director.status();
      if (!current.active || current.phase !== 'stable' || current.epoch !== 0 ||
          CONFIG.director.initialDirector !== local.device)
        throw new Error('Provision this Director member from its verified initial owner or restore its existing Director journal');
      contract.group = [local.device,...directorPeers];
    }
    const prior = identity.instance;
    const ack = await sshTransfer(ssh,local.device,'provision',{...claim,instance:prior,contract});
    if (ack.proof !== createHash('sha256').update(challenge).digest('hex'))
      throw new Error('Destination did not verify the shared transfer credential');
    const deadline = Date.now()+120000;
    let waiting;
    do {
      await new Promise(resolve => setTimeout(resolve,750));
      identity = await identify().catch(error => { waiting = error.message; return null; });
      if (identity?.instance !== prior && identity?.device === target && identity.dns === remote.dns &&
          identity.runtimeReady && identity.runtimeConfigured) break;
      if (identity) waiting = identity.instance === prior ? 'previous instance still answering' : 'replacement instance failed identity or runtime readiness';
      if (Date.now() >= deadline) throw new Error('Destination configuration saved; waiting for its supervised Hub: '+waiting);
    } while (true);
  }
  if (!identity.runtimeReady) throw new Error('Destination runner or data home failed readiness; check its service and repository access');
  if (originalHttpPeers.has(target)) {
    if (!(await discoverPeerRoutes(target)).runtimeReady) throw new Error('Configured transport did not reach the prepared Hub');
    return completePeerSetup(target);
  }
  const contribution = pairing.token(target);
  const setup = await sshTransfer(ssh,local.device,'bootstrap',{...claim,instance:identity.instance,contribution});
  const url = new URL(setup.url);
  if (setup.device !== target || !isPeerHub(url,remote.dns)) throw new Error('Remote Hub identity disagrees');
  pairing.pair(target,url.href,pairCredential(local.device,contribution,target,setup.contribution),true);
  loadPair(target);
  await discoverPeerRoutes(target);
  return completePeerSetup(target);
}
async function completePeerSetup(target) {
  if (instance) {
    const result = await requestTransfer(target,'routes',{verify:true});
    if (result.workspace !== instance || result.device !== target || !result.runtimeReady)
      throw Error('Hub did not verify the paired workspace');
    return {device:target,services:verifiedServices[target],lyraInstalled:false};
  }
  const here = await localDevice();
  checkEnrollment(here);
  const remote = await requestTransfer(target,'enroll-lyra',{device:target});
  if (remote.device !== target) throw new Error('Remote Lyra enrollment identity disagrees');
  if (!remote.enrolled) throw new Error('Remote Lyra enrollment was not verified');
  enrollLyra(here);
  if (!verifiedServices[target]) throw new Error('Peer routes changed during setup; retry discovery');
  return {device:target,services:verifiedServices[target],lyraInstalled:remote.lyraInstalled};
}
function checkEnrollment(device) {
  if (!runner || device !== directorDevice)
    throw new Error('Lyra needs a local checkout and a stable device ID matching this Hub');
}
function enrollLyra(device) {
  checkEnrollment(device);
  const file = path.join(DATA,'config.json');
  const config = existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : {};
  if (!config.lyraPeer || !(config.director?.device || config.handoverDevice)) {
    config.lyraPeer ??= {};
    if (!config.director?.device) config.handoverDevice ??= device;
    const staged = file+'.'+randomUUID();
    writeFileSync(staged,JSON.stringify(config,null,2),{flag:'wx',mode:0o600,flush:true});
    renameSync(staged,file);
  }
  CONFIG.lyraPeer = config.lyraPeer;
  CONFIG.handoverDevice = config.handoverDevice;
  lyraManaged = true;
  lyra ??= enrolledLyra();
}
function isPeerHub(url,dns) {
  return url.protocol === 'https:' && url.hostname === dns && validMount(url.pathname) &&
    !url.username && !url.password && !url.search && !url.hash;
}
function forgetRoutes(id,error) {
  delete verifiedServices[id];
  verifiedWorkers.delete(id);
  if (autoPaired(id)) delete visibleHubs[id];
  peerServices[id] = manualServices[id] || {};
  if (setupState[id] || autoPaired(id)) setupState[id] = {verified:false,error};
}
const routeRequests = new Map();
function discoverPeerRoutes(id,publish) {
  const previous = routeRequests.get(id) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => readPeerRoutes(id,publish)).catch(error => {
    forgetRoutes(id,error.message);
    throw error;
  }).finally(() => { if (routeRequests.get(id) === next) routeRequests.delete(id); });
  routeRequests.set(id,next);
  return next;
}
async function readPeerRoutes(id, publish) {
  const report = await requestTransfer(id, 'routes', {publish});
  const device = (await tailscale()).devices.find(d => !d.self && d.id === id);
  if (!device?.online || !device.dns || report.device !== id || report.dns !== device.dns)
    throw new Error('Remote Atlas identity disagrees with Tailscale');
  if (instance && report.workspace !== instance) throw Error('Paired workspace identity changed');
  if (instance) peerPrepared.set(id,new Set(report.prepared || []));
  const discovered = Object.create(null);
  for (const [name, address] of Object.entries(report.services)) {
    const url = new URL(address);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || url.protocol !== 'https:' ||
        url.hostname !== device.dns || url.username || url.password || !validMount(url.pathname) ||
        url.search || url.hash) throw new Error('Invalid published Atlas route');
    discovered[name] = url.href;
  }
  if (autoPaired(id) && !discovered.atlas) throw new Error('Peer no longer reports a private Atlas Hub route');
  if (autoPaired(id) && Array.isArray(report.relays)) {
    for (const app of report.relays.filter(supervised))
      if (contractFor(app).privateProfile || !discovered[app]) {
        const port = localManifest({path:'apps/'+app})?.port;
        if (port) discovered[app] = localUrl(port);
      }
  }
  verifiedServices[id] = discovered;
  verifiedWorkers.set(id, new Set(Array.isArray(report.workers) ? report.workers.filter(supportsTransferData) : []));
  peerServices[id] = originalHttpPeers.has(id) ? {...manualServices[id],...discovered} : discovered;
  if (discovered.atlas) visibleHubs[id] = discovered.atlas;
  setupState[id] = {verified:true, hub:discovered.atlas || null};
  return {device:id, runtimeReady:report.runtimeReady === true, services:discovered};
}
let runnerReady = false;
const activating = new Set();
const ownerLedger = directorPeers.length && homeReady ? appOwnerLedger(path.join(home.folderFor('atlas'),'app-owners.json')) : null;
const appIntegration = directorPeers.length ? createAppIntegration({
  director, request:(...args) => directorTransport.request(...args), ledger:ownerLedger, device:localDevice,
  registry:routingRegistry, peerServices, port:() => server.address().port, records:() => transfers.records(), activating,
}) : null;
const secrets = createSecrets();
const transferSecrets = instance ? createSecrets(path.join(DATA,'transfer.key')) : secrets;
if (instance && existsSync(path.join(DATA,'transfer.key'))) await transferSecrets.init();
const transferData = createTransferData({
  repo: CONFIG.handoverRepo || HOME_REPO, stateDir: path.join(DATA, 'transfer-data'), secrets:transferSecrets,
  dataFor: runnerDataDir,
  withExclusive: home?.withExclusive,
});
const standaloneData = path.join(os.homedir(), '.local', 'share', 'app-music-ai');
const legacyLyra = CONFIG.lyraPeer?.legacy || [path.join(DATA, 'paired-apps', 'lyra'), path.join(DATA, 'apps', 'lyra'),
  standaloneData, path.join(process.env.XDG_DATA_HOME || path.dirname(standaloneData), 'app-music-ai')];
const enrolledLyra = () => lyraManaged && (CONFIG.lyraPeer || home) && runner ? createLyraIntegration({
  file: lyraFile, device: directorDevice, initialOwner: CONFIG.lyraPeer?.initialOwner,
  api: home?.publication, runtime: lyraRuntime, atlasDir: DATA, backup: CONFIG.lyraPeer?.credentialsDir,
  recipe: () => import(pathToFileURL(path.join(PROJECT_REPO, 'apps/lyra/server/handover.js')).href),
  repoReady: () => verifyLyraWriteAccess(HOME_DIR),
  legacy: legacyLyra,
  standalone: async () => {
    const {inspectLyraLibrary} = await import(pathToFileURL(path.join(PROJECT_REPO, 'apps/lyra/server/handover.js')).href);
    return inspectStandaloneLyra({run, appDirs:[path.resolve(PROJECT_REPO, 'apps/lyra'),
      path.join(os.homedir(), 'project-atlas/apps/lyra'), path.join(os.homedir(), 'app-music-ai')],
      dataDirs:[legacyLyra].flat(), defaultData:standaloneData, inspectLibrary:inspectLyraLibrary});
  },
  service: options => verifyLyraService({ ...options, root: ROOT, run, unit: CONFIG.lyraPeer?.serviceUnit || CONFIG.director?.serviceUnit }),
  runtimeReady: async role => {
    await runner.transfer.prepare('lyra');
    if (role) await verifyLyraRuntime(role);
  },
  canPublish: () => transfers.permitsRun('lyra') && runner.transfer.inspect('lyra').running,
}) : null;
let lyra = enrolledLyra();
async function verifyLyraRuntime(role) {
  const { lyraReadiness } = await import(pathToFileURL(path.join(PROJECT_REPO, 'apps/lyra/server/readiness.js')).href);
  await lyraReadiness(lyraRuntime, { role });
}
const lyraRoutes = appRouting({
  resolve: async name => {
    if (name !== 'lyra') return null;
    const state = await lyraRouteState();
    return state.url && { owner: state.owner, local: state.owner === directorDevice, address: state.url };
  },
  port: () => server.address().port,
});
const dataAdapters = {
  preflight: (app, options) => app === 'lyra' ? requireLyra().preflight(options.role) : transferData.preflight(app, options),
  publish: (app, base, record) => app === 'lyra' ? requireLyra().publishFinal(base, record) : transferData.publish(app, base),
  receive: (app, revision, record) => app === 'lyra' ? requireLyra().receive(revision, record) : transferData.receive(app, revision),
};
function requireLyra() {
  if (!lyra) throw new Error('Configure the Lyra peer and its initial owner on this device');
  if (!(CONFIG.director?.device || CONFIG.handoverDevice) || !peerIds().length)
    throw new Error('Lyra requires a stable device ID and an authenticated handover peer');
  return lyra;
}
const adapters = transferAdapters({ runner, data: dataAdapters, activating, preflight: checkTransfer,
  async installed(app) { saveRunList(); if (app !== 'lyra') await recordLocalInstalls(); } });
const desktopSource = app => app === 'hestia' && !instance && !runner.names().includes(app);
const controlDesktop = stop => desktopHestia(runnerDataDir('hestia'), localManifest({path:'apps/hestia'}).port, stop);
const transfers = createTransferCoordinator({
  file: path.join(DATA, 'handovers.json'), device: localDevice, peers: peerIds, request: requestTransfer,
  ...adapters,
  async preflight(app, role, peer) {
    if (role === 'target' && runnerReady && runner.transfer.inspect(app).unit) {
      const legacy = await destinationService(app,peer);
      const contract = await checkTransfer(app,role,peer,legacy);
      return {...await transferData.preflight(app,{role}), contract, beforeReserve:legacy?.retire};
    }
    if (role !== 'source' || !desktopSource(app)) return adapters.preflight(app,role,peer);
    const contract = await checkTransfer(app,role,peer);
    const state = runner.transfer.inspect(app);
    if (!state.supported || state.running || state.fenced) throw Error(state.reason || 'Hestia is already managed');
    await controlDesktop();
    return {...await transferData.preflight(app,{role}), contract};
  },
  async stop(app,id) {
    for (const [socket,name] of workerSockets) if (name === app) socket.destroy();
    if (desktopSource(app)) await controlDesktop(id);
    await adapters.stop(app);
  },
  verifyOwner: record => record.app !== 'lyra' && appIntegration?.ownership.verifyOwner(record),
  publishOwner: record => record.app !== 'lyra' && appIntegration?.ownership.publishOwner(record),
  async start(app, id, record) {
    if (app === 'lyra') await requireLyra().activate(record);
    if (app === 'hestia' && !instance) {
      const file = runnerDataDir(app) + '.atlas-managed';
      if (!existsSync(file)) await fs.writeFile(file,'{}',{flag:'wx',mode:0o600,flush:true});
    }
    await adapters.start(app);
  },
});

async function destinationService(app,peer) {
  if (!runnerReady) throw new Error('Destination Atlas runner is still starting. Retry in a moment.');
  const state = runner.transfer.inspect(app);
  if (state.running) throw new Error('Destination already runs ' + app + '. Check its owner before retrying.');
  const manifest = localManifest({path:'apps/'+app});
  let legacy;
  if (state.unit && !instance && installPeer(peer)) {
    await prepareAccess(app,peer);
    const settings = envFor(manifest,{port:manifest.port,data:runnerDataDir(app),brain:BRAIN,repo:PROJECT_REPO});
    legacy = await inspectLegacyService({app,manifest,file:state.unit,run,
      env:{...process.env,...settings,...transferredEnv.get(app)}});
  } else if (!state.supported) throw new Error('Destination cannot run ' + app + '. ' + state.reason);
  if (!legacy?.active) await checkWorkerPort(app,manifest.port);
  return legacy;
}

async function checkTransfer(name, role, peer, legacy) {
  if (name === 'lyra') {
    requireLyra();
    if (!runnerReady || !HOME_REPO || MIRRORS.lyra) throw new Error('Lyra requires a ready peer with a private runtime');
    const hash = createHash('sha256').update(JSON.stringify([name, HOME_REPO, CONFIG.lyraPeer?.initialOwner]));
    for (const file of ['handover.js', 'launch.js', 'lifecycle.js', 'readiness.js', 'db.js', 'hoerspiele.js', 'library.js', 'queue.js', 'index.js'])
      hash.update(await fs.readFile(path.join(PROJECT_REPO, 'apps', name, 'server', file)));
    return hash.digest('hex');
  }
  if (!supportsTransferData(name)) throw new Error('This app has no supported local lifecycle');
  if (!runnerReady || (home && !homeReady)) throw new Error('Atlas runner and configured data home must be ready');
  const app = (await readRegistry()).apps.find(entry => folderOf(entry) === name);
  if (!app || name === 'atlas' || (MIRRORS[name] && name !== 'hestia') || !localManifest(app)?.local?.start)
    throw new Error('This app has no supported local lifecycle');
  if (role === 'source' && !runner.has(name) && !desktopSource(name)) throw new Error('App is not managed here');
  if (role === 'target' && ['mnemo','agora'].includes(name) && (!BRAIN || !existsSync(BRAIN)))
    throw new Error('Configure the destination brain before moving ' + name);
  if (name === 'hestia') {
    const dir = runnerDataDir(name);
    const relative = path.relative(HOME_DIR,dir);
    if (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative))
      throw Error('Hestia requires a private profile outside the data checkout');
    if (role === 'target' && !(instance && MIRRORS.hestia?.from === dir) && !existsSync(dir + '.atlas-managed') && existsSync(path.join(dir,'config.json')))
      throw Error('Destination has an independent Hestia profile');
  } else await checkConnections(app);
  // A replay of a saved 'checking' transfer can race the newly spawned
  // source. Wait for its own ready receipt before inspecting the lifecycle.
  if (role === 'source' && runner.transfer.inspect(name).running)
    await runner.transfer.verifyStarted(name,'Source');
  if (role === 'target') {
    if (runner.transfer.inspect(name).running) throw new Error('Target already runs ' + name);
    if (legacy) {
      if (!await runner.installDependencies(name)) throw Error('Target app dependencies are unavailable');
    } else {
      await prepareAccess(name, peer);
      await runner.transfer.prepare(name);
    }
  }
  // Both ends must agree on the effective account before the source drains.
  let connection = 'existing';
  if (name === 'hestia' && codexPolicyEnabled()) {
    const policy = await chatgpt.policy();
    connection = role === 'target' ? await chatgpt.requireReady(policy,await localDevice()) : assignedChatGPT(policy);
  }
  const remote = String(CONFIG.handoverRepo || HOME_REPO).replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '');
  return createHash('sha256').update(JSON.stringify([name, remote, transferSecrets.state.recipient,
    ...(connection === 'existing' ? [] : [connection])])).digest('hex');
}
async function requestTransfer(id, op, record) {
  if (!peerIds().includes(id)) throw new Error('Unconfigured device');
  if (op === 'prepare') {
    if (supportsTransferData(record.app) && appIntegration && !directorPeers.includes(id))
      throw new Error(record.app + ' requires a destination in the existing Director group');
    const registry = record.app === 'lyra' ? { apps: shippedApps } : await readRegistry();
    const here = await localDevice();
    const destination = {[record.app]:{phase:'away',to:id}};
    const publish = supervised(record.app) ? record.app : undefined;
    let address;
    if (autoPaired(id)) {
      const report = await discoverPeerRoutes(id,publish);
      address = report.services[record.app];
    } else {
      address = localDirectory(registry, here, PORT, destination, {[id]:configuredPeers[id]?.services})[record.app];
      if (!address) address = (await discoverPeerRoutes(id,publish)).services[record.app];
    }
    if (!address) throw new Error(id + ' did not report a private HTTPS route for ' + record.app +
      '. Verify the target Atlas version, app manifest and Tailscale Serve mapping, then retry.');
    const apps = registry.apps.filter(app => folderOf(app) === record.app);
    // The old Hestia registry includes browser links to its independent
    // Pi service. Only managed installs and authenticated Atlas peers
    // participate in this profile's single-writer protocol.
    const installs = apps.flatMap(app => (app.installs || [])
      .filter(i => !contractFor(record.app)?.privateProfile || i.managed).map(i => i.device));
    if (record.app === 'lyra') installs.push(...(await lyraInstalls()).map(i => i.device));
    // SSH deployment aliases alone are not evidence of another copy.
    const others = [...httpPeers(), ...directorPeers, ...peerIds().filter(peer => peerServices[peer]?.[record.app] ||
      rememberedInstalls.get(peer)?.some(([,row]) => apps.some(app => app.id === row.app.id)))];
    for (const other of new Set([...others, ...installs])) {
      if (other === here || other === id) continue;
      let state;
      try { state = await requestTransfer(other, 'idle', {app:record.app}); }
      catch (error) { throw new Error('Could not check for another copy on ' + other + '. ' + error.message); }
      if (state.idle !== true) throw new Error('Another copy or handover exists on ' + other);
    }
  }
  if (!httpPeers().includes(id)) return sshTransfer(sshPeers.get(id), await localDevice(), op, record);
  const peer = configuredPeers[id];
  const readRoutes = op === 'routes' && !record.publish;
  const result = await verifiedPeerFetch(hubEndpoint(peer.url,'api/handovers/peer/'+op), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(op === 'instances' || readRoutes ? 10000 : ['status','lyra-health'].includes(op) ? 3500 : 180000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + peerToken(peer), 'X-Atlas-Device': await localDevice() },
    body: JSON.stringify(record),
  });
  const body = await result.json();
  if (!result.ok) throw Object.assign(new Error(body.error || 'Peer rejected transfer'),{peerStatus:result.status});
  return body;
}

async function checkConnections(app) {
  for (const cap of app.requires || []) {
    if (cap === 'git' && (await run('gh', ['auth', 'status'])).ok) continue;
    if (cap === 'network' && (await tailscale(true)).running) continue;
    const index = await fs.readFile(path.join(CONNECTIONS, 'index.json'), 'utf8').then(JSON.parse).catch(() => ({}));
    const ids = [cap, ...(Array.isArray(index[cap]) ? index[cap] : [])];
    let found = false;
    for (const id of ids.filter(v => /^[a-z0-9-]+$/.test(v))) {
      try {
        const c = JSON.parse(await fs.readFile(path.join(CONNECTIONS, id + '.json'), 'utf8'));
        if (c.provides === cap && validSecret(c)) found = true;
      } catch {}
    }
    if (!found) throw new Error('Missing local connection for ' + cap);
  }
}
function isLocalWorker(name,state) {
  return !!(state?.supported && state.running && !state.fenced && transfers.permitsRun(name) &&
    (!contractFor(name)?.publication || lyra?.mayRun()));
}
function ownsRunningApp(name) {
  return runnerReady && isLocalWorker(name,runner.transfer.inspect(name));
}
function reportedOwner(name) {
  const matches = httpPeers().filter(id => verifiedWorkers.get(id)?.has(name));
  return matches.length === 1 ? matches[0] : null;
}
async function hestiaController() {
  const dir = !instance && !transfers.records().hestia && dotDir();
  if (!dir) return null;
  const config = JSON.parse(await fs.readFile(path.join(dir,'config.json'),'utf8'));
  if (!config.remote) return null;
  return hestiaHandover({config, device:await localDevice(), devices:(await tailscale()).devices});
}
async function handoverState() {
  const device = await localDevice();
  const eligible = runnerReady ? runner.names().filter(ownsRunningApp) : [];
  const records = transfers.records();
  await Promise.all(Object.values(records).filter(r => r.phase === 'sending' && !r.error).map(async r => {
    try { r.remotePhase = (await requestTransfer(r.to, 'status', r)).phase; } catch {}
  }));
  const blockers = Object.fromEntries((runnerReady ? runner.names() : []).flatMap(name => {
    const s = runner.transfer.inspect(name);
    return s.reason ? [[name, s.reason]] : [];
  }));
  const owners = appIntegration && director.status().phase !== 'inactive' ? await appIntegration.readOwners().catch(() => ({})) : {};
  if (appIntegration) directorOwners = owners;
  await refreshProxies();
  const lyraState = lyraManaged ? await lyraRouteState() : null;
  const destinations = [...new Set([...httpPeers(), ...directorPeers, ...Object.keys(visibleHubs).filter(id => visibleHubs[id])])].filter(id => id !== device);
  const apps = {};
  for (const name of transferApps) {
    if ((instance && name === 'lyra') || !localManifest({path:'apps/' + name})?.transfer) continue;
    const record = records[name];
    const contract = contractFor(name);
    if (!appIntegration && !contract.publication) {
      if (['away','here'].includes(record?.phase)) owners[name] = record.to;
      else if (eligible.includes(name)) owners[name] = device;
      else if (!record && reportedOwner(name)) owners[name] = reportedOwner(name);
    }
    const peers = appIntegration && !contract.publication ? directorPeers : destinations;
    apps[name] = { peers:peers.filter(id => id !== device), note:contract.note,
      prepared:runner?.has(name) || !!record, canAcquire:!!owners[name] && installPeer(owners[name]) };
  }
  if (lyraState) {
    owners.lyra = lyraState.owner;
    apps.lyra = { ...apps.lyra, peers:destinations, prepared:lyraState.prepared, url:lyraState.url,
      error:lyraState.error, pending:lyraState.pending };
  }
  const controller = await hestiaController().catch(() => null);
  if (controller) {
    owners.hestia = controller.owner;
    apps.hestia = controller.status;
    if (controller.owner === device && !eligible.includes('hestia')) eligible.push('hestia');
  } else if (apps.hestia && runnerReady && desktopSource('hestia') && !records.hestia &&
      !owners.hestia && dotDir() && !existsSync(runnerDataDir('hestia') + '.atlas-managed')) {
    owners.hestia = device;
    apps.hestia.prepared = true;
    apps.hestia.url = 'http://127.0.0.1:' + localManifest({path:'apps/hestia'}).port + '/';
    eligible.push('hestia');
  }
  const adoptionPeers = lyraState && !lyraState.prepared && !lyraState.owner && !records.lyra
    ? peerIds().filter(installPeer) : [];
  const services = structuredClone(verifiedServices);
  for (const name of Object.keys(apps)) {
    const peer = proxyOwner(name);
    if (!peer || owners[name] !== peer) continue;
    const port = relays.port(name);
    const url = port ? localUrl(port) : null;
    apps[name].url = url;
    if (name === 'lyra' && lyraState) lyraState.url = url;
    (services[peer] ??= {})[name] = url;
  }
  return { device, peers: destinations, records, services, manualServices, autoPaired:destinations.filter(autoPaired),
    setup:setupState, eligible, blockers, owners, apps, lyra: lyraState, adoptionPeers };
}

async function localLyraHealth() {
  if (!ownsRunningApp('lyra')) return { healthy: false };
  await lyra.verifyLogin();
  return { healthy: await runner.health('lyra') };
}
// Local bookmarks and app-to-app links keep each app's own origin. Never
// bind a second listener while the local worker is starting or running.
const localUrl = port => 'http://127.0.0.1:' + port + '/';
let directorOwners = {};
function proxyOwner(app) {
  if (!runnerReady || shuttingDown || activating.has(app) || runner.transfer.inspect(app).running) return null;
  const record = transfers.records()[app];
  if (record && record.phase !== 'away') return null;
  let owner = record?.to;
  if (app === 'lyra') {
    const status = lyra?.status();
    if (!status?.prepared || status.owner === directorDevice) return null;
    owner = status.owner;
  } else if (!record) {
    owner = appIntegration ? directorOwners[app] : reportedOwner(app);
  }
  return owner && httpPeers().includes(owner) ? owner : null;
}
async function refreshProxies() {
  if (!runnerReady || shuttingDown) return;
  await Promise.all(transferApps.map(app => {
    const port = proxyOwner(app) && localManifest({path:'apps/'+app})?.port;
    return relays.set(app,port);
  }));
}
// Also repair transfers completed by older versions once both peers update.
// Remember delivery across restarts so Disconnect is respected.
let googleDelivery;
async function syncHestiaGoogle() {
  const record = transfers.records().hestia;
  if (instance || record?.phase !== 'away' || !autoPaired(record.to) || !secrets.state.available) return;
  if (googleDelivery) return googleDelivery;
  googleDelivery = (async () => {
    const receipt = path.join(DATA,'hestia-google-receipt');
    if (await fs.readFile(receipt,'utf8').catch(() => '') === record.id) return;
    const status = await run('tailscale',['status','--json']);
    if (!status.ok || !sameAccountLogin(JSON.parse(status.out),record.to)) return;
    const encrypted = await sealGoogle(runnerDataDir('hestia'),record,secrets);
    if (!encrypted) return;
    const reply = await requestTransfer(record.to,'hestia-google',{id:record.id,encrypted});
    if (['existing','connected','different-client'].includes(reply.status))
      await fs.writeFile(receipt,record.id,{mode:0o600,flush:true});
    if (reply.status === 'different-client') log('Hestia kept the destination Google client.');
  })().catch(() => log('Hestia Google connection pending. Will retry with the paired owner.'))
    .finally(() => { googleDelivery = null; });
  return googleDelivery;
}
async function moveApp(...args) {
  const [name,target,retry] = args;
  const previous = transfers.records()[name];
  if (name === 'hestia' && codexPolicyEnabled() && (!retry || previous?.phase === 'checking')) {
    const expected = assignedChatGPT(await chatgpt.policy());
    if (!['existing','none'].includes(expected)) {
      // Check before journalling a new move. A sign-in prompt should not
      // leave a pending handover if Florian decides to stay on the source.
      const {id} = await chatgptDevice(target,'ready');
      if (id !== expected) throw Error('Devices disagree about the Hestia ChatGPT assignment.');
    }
  }
  const result = await transfers.move(...args);
  await refreshProxies();
  if (result.app === 'hestia') await syncHestiaGoogle();
  return result;
}
async function lyraInstalls() {
  // A new standby can still have the pre-data-home registry. Check the same
  // sources as store.initHome without initializing or writing on the standby.
  let registry;
  if (director.status().phase !== 'inactive') registry = await readRegistry();
  else {
    try { registry = await store.read(); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      for (const file of [path.join(DATA,'data-atlas','registry.json'), path.join(DATA,'registry.json')]) {
        try { registry = JSON.parse(await fs.readFile(file,'utf8')); break; }
        catch (failure) { if (failure.code !== 'ENOENT') throw failure; }
      }
    }
  }
  return (registry?.apps ?? shippedApps).filter(app => folderOf(app) === 'lyra' || app.id === 'echo')
    .flatMap(app => app.installs || []);
}
async function checkLyraAdoption(other, devices) {
  verifyAdoptionPair(devices, directorDevice, other);
  if (MIRRORS.lyra) throw new Error('Lyra adoption requires a private runtime');
  if (!installPeer(other)) throw new Error('Choose an authenticated Lyra peer');
  if (!runnerReady || !homeReady) throw new Error('Lyra adoption requires a ready runner and data home');
  const peer = requireLyra();
  const installs = await lyraInstalls();
  auditLyraParticipation({devices, grant:peer.status(), initialOwner:CONFIG.lyraPeer?.initialOwner,
    transfer:transfers.records().lyra, intent:peer.adoptionIntent(), installs, services:peerServices});
  if (peer.adoptionPartner() && peer.adoptionPartner() !== other)
    throw new Error('Existing Lyra adoption with ' + peer.adoptionPartner());
  if (peer.status().pending || home.status.publication?.pending)
    throw new Error('Resolve the pending Lyra publication first');
  return peer;
}
async function localLyraAdoption(other, op, message) {
  const {devices, intent} = message;
  const peer = await checkLyraAdoption(other, devices);
  if (op === 'inspect-lyra') {
    await verifyDirectorService({root:ROOT, run, unit:CONFIG.lyraPeer?.serviceUnit || CONFIG.director?.serviceUnit});
    if (!peer.mayRun() && runner.transfer.inspect('lyra').running) throw new Error('Unexpected Lyra worker');
    const homeId = createHash('sha256').update(HOME_REPO).digest('hex');
    const state = await peer.inspectAdoption({devices, checkLogin:message.checkLogin === true});
    if (!state.standalone && !runner.transfer.inspect('lyra').running)
      await checkWorkerPort('lyra', localManifest({path:'apps/lyra'})?.port || 4800);
    if (autoPaired(other) && !peerServices[other]?.lyra) await discoverPeerRoutes(other);
    const route = new URL(serviceUrl(peerServices[other]?.lyra) || 'about:blank');
    const bookmarkReady = Boolean(autoPaired(other) && verifiedServices[other]?.atlas ||
      route.protocol === 'https:' && route.hostname.endsWith('.ts.net') && !route.search && !route.hash);
    return {...state, devices, homeId, bookmarkReady};
  }
  verifyAdoptionPair(devices, directorDevice, other, intent);
  if (!intent || intent.owner !== message.owner || intent.homeId !== createHash('sha256').update(HOME_REPO).digest('hex'))
    throw new Error('Invalid Lyra adoption intent or data home');
  const pending = peer.adoptionIntent();
  if (pending && JSON.stringify(pending) !== JSON.stringify(intent))
    throw new Error('Lyra adoption differs from its verified intent');
  if (op === 'adopt-lyra') {
    if (!/^[a-f0-9]{40}$/.test(message.snapshot))
      throw new Error('Invalid Lyra adoption authority');
    await transfers.localWrite('lyra', () => peer.adopt(message));
  } else {
    if (!peer.status().prepared || peer.status().owner !== message.owner || await peer.owner() !== message.owner ||
        peer.mayRun() !== (message.owner === directorDevice)) throw new Error('Lyra authority changed');
    if (op === 'finish-lyra') {
      peer.finishAdoption(other);
      return {device:directorDevice, devices};
    }
    if (peer.mayRun()) await transfers.localWrite('lyra', async () => {
      if (!runner.transfer.inspect('lyra').running) {
        await runner.add('lyra');
        await runner.transfer.verifyStarted('lyra');
      }
      if (!(await localLyraHealth()).healthy) throw new Error('Adopted Lyra worker failed its health check');
      saveRunList();
    });
    else if (runner.transfer.inspect('lyra').running) throw new Error('Unexpected Lyra standby worker');
    await refreshProxies();
    if (!peer.mayRun()) {
      const port = localManifest({path:'apps/lyra'})?.port || 4800;
      if (relays.port('lyra') !== port) throw new Error('Cannot bind the local Lyra bookmark port');
      const state = await lyraRouteState();
      if (state.owner !== other) throw new Error(state.error || 'Lyra bookmark owner changed');
      if (!(await requestTransfer(other,'lyra-health',{})).healthy)
        throw new Error('The active Lyra owner is unavailable');
    }
  }
  return {device:directorDevice, devices};
}
async function adoptExistingLyra(target, choice, onlyStandalone = false) {
  if (!installPeer(target)) throw new Error('Choose an authenticated Lyra peer');
  const devices = [directorDevice,target].sort();
  const invoke = async (id, op, args) => {
    const message = {...args, devices};
    try {
      const result = id === directorDevice ? await localLyraAdoption(target, op, message) : await requestTransfer(id, op, message);
      if (result.device !== id || JSON.stringify(result.devices) !== JSON.stringify(devices))
        throw new Error('Lyra response disagrees with the selected pair');
      return result;
    } catch (error) { throw new Error(id + ' ' + op + ': ' + error.message); }
  };
  return adoptLyraPair({ devices, choice, onlyStandalone,
    inspect:id => invoke(id, 'inspect-lyra'), preflight:id => invoke(id, 'inspect-lyra', {checkLogin:true}),
    prepare:(id, args) => invoke(id, 'adopt-lyra', args),
    reconcile:(id, args) => invoke(id, 'reconcile-lyra', args),
    finish:(id, args) => invoke(id, 'finish-lyra', args) });
}
async function checkWorkerPort(name, port) {
  if (port && relays.port(name) === port) return;
  await assertPortFree(port);
}
async function lyraRouteState() {
  const state = { ...(lyra?.status() || { prepared: false }), publication: home?.status.publication,
    equalPeers: Boolean(CONFIG.lyraPeer && !CONFIG.director) };
  state.pending ||= Boolean(state.publication?.pending);
  state.error ||= state.publication?.error || '';
  try {
    const owner = await requireLyra().owner();
    const local = owner === directorDevice;
    const healthy = owner && (local ? await localLyraHealth() : await requestTransfer(owner, 'lyra-health', {})).healthy;
    if (healthy && !local && !peerServices[owner]?.lyra) await discoverPeerRoutes(owner);
    const url = healthy && (local ? 'http://127.0.0.1:' + runner.list().find(row => row.name === 'lyra').port + '/' : serviceUrl(peerServices[owner]?.lyra));
    return { ...state, owner, url: url || null };
  } catch (error) { return { ...state, url: null, error: state.error || error.message }; }
}
function localManifest(app) {
  const folder = folderOf(app);
  if (!PROJECT_REPO || !folder) return null;
  try { return localAppManifest(PROJECT_REPO, folder, CONFIG.ports); } catch { return null; }
}
// The apps run here are this machine's config "run" list; an install or removal from Atlas changes it.
function saveRunList() {
  const file = path.join(DATA, 'config.json');
  let cfg = {};
  try { cfg = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  cfg.run = runner.names();
  if (instance) cfg.prepared = [...preparedApps];
  writeFileSync(file + '.tmp', JSON.stringify(cfg, null, 2));
  renameSync(file + '.tmp', file);
}
// What Atlas runs here is recorded in the registry as installed on this device.
async function recordLocalInstalls() {
  if (instance) return; // Local URLs are projected at read time, never trusted from a different checkout.
  if (!runner || CONFIG.bootstrapStandby && !directorPeers.length) return;
  const reg = await readRegistry();
  const here = await selfDevice();
  let changed = false;
  for (const name of runner.names()) {
    const app = reg.apps.find((a) => folderOf(a) === name);
    const m = app && localManifest(app);
    if (!app || !m?.port) continue;
    app.installs ||= [];
    const entry = { device: here, url: `http://127.0.0.1:${m.port}/`, managed: true, local: true, port: m.port };
    const i = app.installs.findIndex((x) => x.device === here);
    if (i < 0) { app.installs.push(entry); changed = true; }
    else if (!app.installs[i].local || app.installs[i].prepared || app.installs[i].port !== m.port || app.installs[i].url !== entry.url) { app.installs[i] = entry; changed = true; }
  }
  // A desktop app already installed here (its atlas.json "local.installed" path exists) counts too.
  for (const app of reg.apps) {
    const m = localManifest(app);
    if (!m?.local?.installed || app.installs?.some((x) => x.device === here)) continue;
    if (!existsSync(expandEnv(m.local.installed))) continue;
    (app.installs ||= []).push({ device: here, url: '', managed: true, local: true, desktop: true });
    changed = true;
  }
  if (changed) {
    if (!HOME_REPO && !DATA_REPO && !CONFIG.director && !previouslyPaired) await store.write(reg, 'atlas: local runner inventory');
    else if (active()) await writeRegistry(reg, `atlas: apps run on ${here} recorded`);
    else {
      const installs = reg.apps.flatMap(a => (a.installs || []).filter(i => i.local && !i.prepared && i.device === here)
        .map(i => ({id:a.id, port:i.port, desktop:i.desktop === true})));
      await directorTransport.request(await currentDirector(),'record-installs',{installs});
    }
    probes.clear();
  }
}

/* ---------- Desktop apps (Odysseus): rebuilt here when their folder in the repo changed ---------- */

// desktop.json in Atlas's data folder: { <folder>: <git tree id of apps/<folder> it was built from> }.
const DESKTOP_FILE = path.join(DATA, 'desktop.json');
const desktopBuilt = () => { try { return JSON.parse(readFileSync(DESKTOP_FILE, 'utf8')); } catch { return {}; } };
function markBuilt(name, version) {
  const all = desktopBuilt();
  all[name] = version;
  writeFileSync(DESKTOP_FILE + '.tmp', JSON.stringify(all, null, 2));
  renameSync(DESKTOP_FILE + '.tmp', DESKTOP_FILE);
}
async function desktopVersion(name) {
  const r = await run('git', ['-C', PROJECT_REPO, 'rev-parse', `HEAD:apps/${name}`], 15000);
  return r.ok ? r.out.trim() : '';
}
// What the Apps view shows per desktop app: { state: current | waiting | building | failed, at, error }.
const desktopStatus = {};
let desktopBusy = false;
// After every deploy check: a desktop app installed here whose folder changed is built again, at once
// if it is closed, else the first time it is found closed (every 5 minutes).
async function updateDesktopApps() {
  if (instance || desktopBusy || !PROJECT_REPO) return;
  desktopBusy = true;
  try {
    const reg = await readRegistry();
    const here = await selfDevice();
    const built = desktopBuilt();
    for (const app of reg.apps) {
      if (!(app.installs || []).some((i) => i.desktop && i.device === here)) continue;
      const m = localManifest(app), name = folderOf(app);
      if (!m?.local?.install || !name) continue;
      const exe = m.local.installed ? expandEnv(m.local.installed) : '';
      const version = await desktopVersion(name);
      const plan = desktopPlan({ version, built: built[name], running: await isRunning(exe) });
      if (plan === 'record') { markBuilt(name, version); continue; }
      if (plan === 'current') { desktopStatus[name] = { state: 'current', at: new Date().toISOString() }; continue; }
      if (plan === 'wait') {
        if (desktopStatus[name]?.state !== 'waiting') log(`desktop: ${app.name} has new code; built once it is closed`);
        desktopStatus[name] = { state: 'waiting', at: new Date().toISOString() };
        continue;
      }
      desktopStatus[name] = { state: 'building', at: new Date().toISOString() };
      log(`desktop: building ${app.name} (${String(built[name]).slice(0, 7)} → ${version.slice(0, 7)})`);
      const lines = [];
      try {
        await buildDesktop({ cwd: path.join(PROJECT_REPO, 'apps', name), install: m.local.install, line: (l) => lines.push(l) });
        markBuilt(name, version);
        desktopStatus[name] = { state: 'current', at: new Date().toISOString() };
        log(`desktop: ${app.name} installed`);
        probes.clear();
      } catch (e) {
        // Tried again at the next check; a build opened mid-way fails here and goes through later.
        desktopStatus[name] = { state: 'failed', at: new Date().toISOString(), error: e.message };
        log(`desktop: ${app.name} failed: ${e.message} | ${lines.slice(-3).join(' | ')}`);
      }
    }
  } finally { desktopBusy = false; }
}

// Coalesce repeated requests while the destination is preparing dependencies.
const preparingInstalls = new Map();
const installPeer = id => peerIds().includes(id) && (httpPeers().includes(id) || directorPeers.includes(id));
async function stageInstall(name) {
  if (typeof name !== 'string' || !/^[a-z0-9-]+$/.test(name) || name === 'atlas') throw new Error('Invalid standby app');
  if (name === 'lyra' && CONFIG.lyraPeer?.initialOwner === directorDevice && !requireLyra().status().prepared)
    throw new Error('Initialize the Lyra owner before installing standby copies');
  const transfer = transfers.records()[name];
  if (transfer && !['away','here'].includes(transfer.phase)) throw new Error('Handover in progress');
  const app = { path: 'apps/' + name };
  if (!preparingInstalls.has(name)) {
    const operation = stageRunnerInstall(name, { runner, manifest: localManifest(app), lyra: requireLyra });
    preparingInstalls.set(name, operation.finally(() => preparingInstalls.delete(name)));
  }
  return preparingInstalls.get(name);
}

async function installPlan(appId, deviceId) {
  const reg = await readRegistry();
  const app = reg.apps.find((a) => a.id === appId);
  if (!app) return { error: 'no such app' };
  const local = deviceId === await selfDevice();
  if (instance && !local) {
    const manifest = localManifest(app);
    const reason = !installPeer(deviceId) ? 'Install Atlas on this device first' :
      !supportsTransferData(folderOf(app)) || !manifest?.transfer ? 'No standby recipe for this app' : '';
    return {app,reg,kind:'standby',manifest,target:deviceId,installable:!reason,reason};
  }
  if (instance) {
    const manifest = localManifest(app);
    const reason = !manifest?.local?.start ? 'No local server' :
      folderOf(app) === 'hestia' && !MIRRORS.hestia ? 'Enable the Hestia mirror before starting Hestia' : '';
    return {app,reg,kind:'local',manifest,installable:!reason,reason};
  }
  if (!atlasServiceRecipe(app.repo, app.path)) {
    const name = folderOf(app);
    const manifest = localManifest(app);
    const paired = local ? name !== 'lyra' || !!lyra && peerIds().some(installPeer) :
      installPeer(deviceId) || directorPeers.includes(deviceId) || Boolean(visibleHubs[deviceId]);
    const reason = !paired ? 'Choose a paired Atlas device' :
      !['fburgerdev/project-atlas','meet-project-atlas/project-atlas'].includes(app.repo) || !name || name === 'atlas' || !manifest?.local?.start || !Number.isInteger(manifest.port)
        ? 'This app has no supported standby recipe' : '';
    return { app, reg, kind: 'standby', manifest, target: deviceId, installable: !reason, reason };
  }
  if (local) return { app, reg, installable: false, reason: 'Atlas already runs here' };
  const target = reg.deviceSsh?.[deviceId];
  const dev = (await tailscale()).devices.find((d) => d.id === deviceId);
  const out = { app, target, dev, reg, installable: false, reason: '' };
  if (!app.repo) out.reason = 'the app has no repo';
  else if (!target) out.reason = 'the device has no SSH target yet (Devices → Edit)';
  else if (dev && dev.os && dev.os !== 'linux') out.reason = `installing on ${dev.os} comes later; Linux only for now`;
  if (app.repo) Object.assign(out, await manifestFor(app.repo, app.path));
  if (!out.reason && out.error) out.reason = out.error;
  out.installable = !out.reason;
  return out;
}

/* ---------- Connection broker: credentials encrypted in data-atlas, handed to devices ---------- */


async function readSecret(id) {
  const text = await store.readText(secretPath(id));
  return text ? secrets.decrypt(text) : null;
}

async function storeSecret(id, secret, message) {
  if (!validSecret(secret)) throw new Error('that credential is incomplete');
  await store.writeText(secretPath(id), await secrets.encrypt(secret), message);
  const reg = await readRegistry();
  const conn = reg.connections.find((c) => c.id === id);
  conn.secret = true;
  conn.status = 'connected';
  if (secret.email) conn.note = conn.note || secret.email;
  conn.kind = secret.type === 'key' ? 'key' : secret.type;
  await writeRegistry(reg, `${message} (registry)`);
  return conn;
}

// Puts (or takes back) connection files on one device: over SSH, or directly when it is this machine.
// `onLine` gets progress lines. Updates handedTo in the registry.
async function handOver(deviceId, { put = [], take = [] }, onLine = () => {}) {
  const reg = await readRegistry();
  const self = (await tailscale()).devices.find((d) => d.self)?.id;
  const files = [];
  for (const id of put) {
    const conn = reg.connections.find((c) => c.id === id);
    const secret = conn && await readSecret(id);
    if (!secret) { onLine(`${id}: no stored credential, skipped`); continue; }
    files.push({ id, file: deviceFile(conn, secret) });
  }
  // The index as it will be after this change.
  for (const c of reg.connections) {
    c.handedTo = (c.handedTo || []).filter((d) => !(d === deviceId && take.includes(c.id)));
    if (files.some((f) => f.id === c.id) && !c.handedTo.includes(deviceId)) c.handedTo.push(deviceId);
  }
  const index = deviceIndex(reg, deviceId);
  if (deviceId === self) {
    const dir = CONNECTIONS;
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    for (const f of files) { await fs.writeFile(path.join(dir, f.id + '.json'), JSON.stringify(f.file, null, 2) + '\n', { mode: 0o600 }); onLine(`${f.id}: handed over`); }
    for (const id of take) { await fs.rm(path.join(dir, id + '.json'), { force: true }); onLine(`${id}: taken back`); }
    await fs.writeFile(path.join(dir, 'index.json'), JSON.stringify(index, null, 2) + '\n', { mode: 0o600 });
  } else {
    const target = reg.deviceSsh?.[deviceId];
    if (!target) throw new Error(`${deviceId} has no SSH target`);
    let ok = false;
    const code = await sshRun(target, handoverScript({ put: files, remove: take, index }), (line) => {
      const p = parseLine(line);
      if (p.kind === 'done') ok = true; else if (p.kind === 'step') onLine(p.text); else if (line.trim()) onLine(line);
    });
    if (!ok || code !== 0) throw new Error(code === 255 ? `could not reach ${target} over SSH` : 'the handover did not finish');
  }
  const verb = [files.length && `handed ${files.map((f) => f.id).join(', ')} to`, take.length && `took ${take.join(', ')} back from`].filter(Boolean).join(' and ');
  if (verb) await writeRegistry(reg, `atlas: ${verb} ${deviceId}`);
}

// A job that runs a local async task (for the dialog's log), like startJob does for SSH scripts.
function taskJob(title, fn) {
  const job = { id: randomUUID().slice(0, 8), title, state: 'running', lines: [], result: null, at: new Date().toISOString() };
  jobs.set(job.id, job);
  fn((l) => job.lines.push('· ' + l))
    .then(() => { job.state = 'done'; })
    .catch((e) => { job.state = 'failed'; job.error = String(e.message || e); job.lines.push('✗ ' + job.error); })
    .finally(() => log('job', job.id, title, job.state, job.error || ''));
  return job;
}

// Where Dot keeps its Google sign-in on this machine (to take it over without signing in again).
function dotDir() {
  if (instance) return existsSync(path.join(DATA,'hestia','config.json')) ? path.join(DATA,'hestia') : null;
  const dirs = [MIRRORS.hestia?.from, process.env.APP_AI_DATA, path.join(DATA,'apps','hestia'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'app-ai'),
    process.platform === 'darwin' && path.join(os.homedir(),'Library','Application Support','app-ai'),
    path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'app-ai')].filter(Boolean);
  return dirs.find((d) => existsSync(path.join(d, 'config.json'))) || null;
}
async function googleClient(id) {
  const stored = await readSecret(id).catch(() => null);
  if (stored?.client_id) return { client_id: stored.client_id, client_secret: stored.client_secret };
  const d = dotDir();
  if (!d) return null;
  const g = JSON.parse(await fs.readFile(path.join(d, 'config.json'), 'utf8')).google || {};
  return g.clientId && g.clientSecret ? { client_id: g.clientId, client_secret: g.clientSecret } : null;
}
const googleStates = new Map(); // state -> { id, expires }
const redirectUri = () => `http://127.0.0.1:${PORT}/api/conn/google/callback`;

/* ---------- Live sources, cached ---------- */

function cached(ttlMs, fn) {
  let at = 0, value, pending;
  const get = async (force) => {
    if (!force && value !== undefined && Date.now() - at < ttlMs) return value;
    if (!pending) pending = fn().then((v) => { value = v; at = Date.now(); return v; }).finally(() => { pending = null; });
    return pending;
  };
  get.clear = () => { at = 0; };
  return get;
}

const tailscale = cached(20_000, async () => {
  const offline = {running:false, devices:instance ? [{id:CONFIG.handoverDevice || instance,hostname:os.hostname(),self:true,online:true,os:process.platform}] : []};
  const r = await run('tailscale', ['status', '--json']);
  if (!r.ok) return offline;
  try {
    const j = JSON.parse(r.out);
    if (j.BackendState !== 'Running' || !j.Self) return offline;
    const host = (p) => (p.DNSName || p.HostName || '').split('.')[0].toLowerCase();
    const dev = (p, self) => ({
      id: host(p), nodeId:p.ID, hostname: p.HostName, dns: (p.DNSName || '').replace(/\.$/, ''), os: p.OS,
      ip: (p.TailscaleIPs || [])[0] || '', online: self ? true : !!p.Online, self,
      lastSeen: p.LastSeen && !p.LastSeen.startsWith('0001') ? p.LastSeen : null,
    });
    return {
      running: j.BackendState === 'Running',
      devices: [dev(j.Self, true), ...Object.values(j.Peer || {}).map((p) => dev(p, false))],
    };
  } catch { return offline; }
});

const github = cached(10 * 60_000, async () => {
  const auth = await run('gh', ['auth', 'status']);
  const owners = instance ? [...new Set([CONFIG.appRepo,HOME_REPO,CONFIG.echoRepo].filter(r=>!path.isAbsolute(r)).map(r=>r.split('/')[0]))] : ['fburgerdev', 'TheOater', 'meet-project-atlas'];
  const lists = await Promise.all(owners.map((o) =>
    run('gh', ['repo', 'list', o, '--limit', '200', '--json', 'nameWithOwner,isPrivate,pushedAt,description,url'], 30000)));
  const repos = lists.flatMap((r) => { try { return r.ok ? JSON.parse(r.out) : []; } catch { return []; } })
    .map((x) => ({ name: x.nameWithOwner, private: x.isPrivate, pushedAt: x.pushedAt, description: x.description || '', url: x.url }))
    .sort((a, b) => (b.pushedAt || '').localeCompare(a.pushedAt || ''));
  return { loggedIn: auth.ok, repos };
});

// Two tries before "down": the first request after a start can be slow (DNS, TLS over Tailscale).
async function probe(url, expectedRelay = null) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: 'manual' });
      await res.body?.cancel();
      if (res.headers.get('x-atlas-loopback') !== expectedRelay) return 'down';
      if (res.status < 500) return 'up';
    } catch {}
  }
  return 'down';
}

const probes = cached(20_000, async () => {
  const reg = await routingRegistry();
  const here = await selfDevice();
  const jobs = reg.apps.flatMap((a) => (a.installs || []).filter((i) => serviceUrl(i.url, i.device !== here)).map(async (i) => [installKey(a.id, i.device), await probe(i.url)]));
  const out = Object.fromEntries(await Promise.all(jobs));
  // A desktop app on this machine (Odysseus) has no page to ask: it is up while its installed program is there.
  for (const a of reg.apps) {
    const i = (a.installs || []).find((x) => x.desktop && !x.url && x.device === here);
    const where = i && localManifest(a)?.local?.installed;
    if (where) out[installKey(a.id, here)] = existsSync(expandEnv(where)) ? 'up' : 'down';
  }
  return out;
});

async function inspectLocal(app, install) {
  const service = await inspectService(serviceUrl(install.url, false));
  const process = runner?.list().find(row => row.name === folderOf(app));
  const exe = install.desktop && localManifest(app)?.local?.installed;
  const active = service.up || (exe && await isRunning(expandEnv(exe)));
  const status = active ? 'running' : process?.pid ? 'unreachable' : exe || process || install.url ? 'stopped' : 'unverified';
  return { ...service, status, revision: app.id === 'atlas' ? runner?.status.revision : process?.revision };
}

const activeWorkers = () => [{name:'atlas',pid:process.pid,port:server.address().port}, ...(runner?.list() || [])];
const localInstances = cached(5000, async () => {
  const [reg, here] = await Promise.all([readRegistry(), selfDevice()]);
  const entries = withWorkers(reg,here,activeWorkers()).apps.flatMap(app => (app.installs || []).filter(i => i.device === here)
    .map(async i => [installKey(app.id, here), { ...await inspectLocal(app, i), appId: app.id,
      name: app.name, native: !!i.desktop, url: serviceUrl(i.url, true) }]));
  return Object.fromEntries(await Promise.all(entries));
});

const rememberedInstalls = new Map();
const dashboardInstances = cached(20000, async () => {
  const [registry, here, local] = await Promise.all([readRegistry(), selfDevice(), localInstances(true)]);
  return collectInstances({ registry:withWorkers(registry,here,activeWorkers()), here, peers: peerIds(), services: peerServices, autoPaired, remembered: rememberedInstalls,
    request: id => requestTransfer(id, 'instances', {}),
    inspectLocal: (app, i) => local[installKey(app.id, i.device)] });
});

const manageStartup = mode => instance ? startup(DATA,mode) : profileStartup({
  repo:PROJECT_REPO, unit:CONFIG.workspaceUnit || CONFIG.director?.serviceUnit || 'atlas.service'
},mode);
const bootStatus = cached(60000,async () => manageStartup().catch(()=>null));
async function liveState(force = false) {
  const [ts, gh, pr] = await Promise.all([tailscale(force), github(force), probes(force)]);
  return {
    instance, workspace, ports: CONFIG.ports,
    ...(workspace && {standby:CONFIG.bootstrapStandby || null, startup:await bootStatus(force)}),
    devices: ts.devices.map(d => ({...d,hub:d.online && visibleHubs[d.id] || null,
      ...(instance && {sshUser:CONFIG.instancePeers?.[d.id]?.user})})),
    selfDevice: CONFIG.handoverDevice || ts.devices.find(d => d.self)?.id || os.hostname().toLowerCase(),
    repos: gh.repos,
    checks: { tailscale: ts.running, github: gh.loggedIn },
    probes: pr,
    desktop: desktopStatus,
    sync: store.status,
    home: home ? home.status : null,
    secrets: { available: secrets.state.available, reason: secrets.state.reason },
    at: new Date().toISOString(),
  };
}

/* ---------- App icons: each app's own icon, read from the page it serves ---------- */

const iconCache = new Map(); // appId -> { at, type, body } (body null = none found)

async function appIcon(appId) {
  const hit = iconCache.get(appId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit;
  const reg = await readRegistry();
  const app = reg.apps.find((a) => a.id === appId);
  let found = null;
  const here = await selfDevice();
  for (const inst of (app?.installs || []).filter((i) => serviceUrl(i.url, i.device !== here))) {
    try {
      const page = await fetch(inst.url, { signal: AbortSignal.timeout(5000) });
      const html = await page.text();
      const tag = (html.match(/<link[^>]+rel=["'](?:shortcut )?icon["'][^>]*>/i) || [])[0];
      const href = tag && (tag.match(/href=["']([^"']+)["']/i) || [])[1];
      if (!href) continue;
      const res = await fetch(new URL(href, inst.url), { signal: AbortSignal.timeout(5000) });
      if (!res.ok) continue;
      found = { type: res.headers.get('content-type') || 'image/svg+xml', body: Buffer.from(await res.arrayBuffer()) };
      break;
    } catch {}
  }
  // An app with no page of its own (the Odysseus browser, a desktop app) has its icon in the monorepo.
  if (!found && app?.path) {
    const base = path.resolve(ROOT, '..', '..', app.path);
    for (const rel of ['public/icon.svg', 'assets/icon.svg']) {
      try { found = { type: 'image/svg+xml', body: await fs.readFile(path.join(base, rel)) }; break; } catch {}
    }
  }
  const entry = { at: Date.now(), ...(found || { type: '', body: null }) };
  iconCache.set(appId, entry);
  return entry;
}

/* ---------- lib-ui: the copy in lib-ui/, a newer one from GitHub taken after start ---------- */

const libUi = createLibUi({ bundled: path.join(ROOT, 'lib-ui'), cache: path.join(DATA, 'lib-ui'), repo: migrated && !process.env.ATLAS_LIB_UI ? CONFIG.appRepo : LIB_UI, dir: LIB_UI_DIR, log });

/* ---------- HTTP ---------- */

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

/* Edge keeps a window's favicon by its URL, so a changed icon.svg would keep showing the old one.
   The page and the manifest get icon.svg?v=<content hash>: a new icon is a new URL. */
async function versionIcon(body) {
  let svg;
  try { svg = await fs.readFile(path.join(PUBLIC, 'icon.svg')); } catch { return body; }
  const v = createHash('sha256').update(svg).digest('hex').slice(0, 8);
  return body.toString('utf8').replace(/(["'])icon\.svg\1/g, `$1icon.svg?v=${v}$1`);
}

async function readBody(req, limit = 2 << 20) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error('too large');
    chunks.push(chunk);
  }
  // A UTF-8 character may straddle chunks. Commit hashes depend on the exact bytes.
  return Buffer.concat(chunks).toString('utf8');
}

async function connRoute(id, action, req, res) {
  let body = {};
  try { const t = await readBody(req); body = t ? JSON.parse(t) : {}; } catch { return send(res, 400, { error: 'not JSON' }); }
  const reg = await readRegistry();
  const conn = reg.connections.find((c) => c.id === id);
  if (!conn) return send(res, 404, { error: 'no such connection' });
  try {
    if (action === 'key') {
      await storeSecret(id, { type: 'key', key: String(body.key || '').trim() }, `atlas: key for ${conn.name} stored`);
      return send(res, 200, { ok: true });
    }
    if (action === 'import' && body.source === 'brain') {
      // The resolved brain (apps/mnemo in the data home with brain: "mnemo"); without a setting, as before, Hestia's clone.
      const brain = BRAIN_AT.set ? BRAIN : (dotDir() ? path.join(dotDir(), 'brain') : '');
      const file = path.join(brain, 'Core', 'Secrets.md.age');
      if (!brain || !existsSync(file)) throw new Error("the brain's secrets were not found on this machine");
      const value = await secrets.lineFrom(file, String(body.name || '').trim());
      await storeSecret(id, { type: 'key', key: value }, `atlas: key for ${conn.name} taken from the brain`);
      return send(res, 200, { ok: true });
    }
    if (action === 'import' && body.source === 'dot') {
      const d = dotDir();
      if (!d || !existsSync(path.join(d, 'google-token.json'))) throw new Error("Dot's Google sign-in was not found on this machine");
      const token = JSON.parse(await fs.readFile(path.join(d, 'google-token.json'), 'utf8'));
      const g = JSON.parse(await fs.readFile(path.join(d, 'config.json'), 'utf8')).google || {};
      await storeSecret(id, { type: 'google', client_id: g.clientId, client_secret: g.clientSecret, refresh_token: token.refresh_token, scope: token.scope || '', email: token.email || '' },
        `atlas: ${conn.name} sign-in taken over from Dot`);
      return send(res, 200, { ok: true });
    }
    if (action === 'handover' || action === 'takeback') {
      const device = String(body.device || '');
      if (!device) throw new Error('which device?');
      const put = action === 'handover' ? [id] : [], take = action === 'takeback' ? [id] : [];
      const job = taskJob(`${action === 'handover' ? 'Hand' : 'Take'} ${conn.name} ${action === 'handover' ? 'to' : 'back from'} ${device}`, (line) => handOver(device, { put, take }, line));
      return send(res, 202, { job: job.id });
    }
    if (action === 'forget') {
      const job = taskJob(`Forget ${conn.name}`, async (line) => {
        for (const d of conn.handedTo || []) await handOver(d, { take: [id] }, line);
        await store.remove(secretPath(id), `atlas: credential for ${conn.name} removed`);
        const r = await readRegistry();
        const c = r.connections.find((x) => x.id === id);
        c.secret = false; c.status = 'off'; c.handedTo = [];
        await writeRegistry(r, `atlas: ${conn.name} forgotten (registry)`);
        line('the stored credential is deleted');
      });
      return send(res, 202, { job: job.id });
    }
    return send(res, 400, { error: 'unknown action' });
  } catch (e) {
    return send(res, 400, { error: String(e.message || e) });
  }
}

function page(res, code, text) {
  send(res, code, `<!doctype html><meta charset="utf-8"><body style="font:15px system-ui;background:#1b1d2a;color:#dfe1ee;padding:40px">${text.replace(/</g, '&lt;')}<p><a style="color:#f5b75c" href="/#connections">Back to Atlas</a></p>`, 'text/html');
}

async function googleRoute(p, url, res) {
  if (p === '/api/conn/google/start') {
    const id = url.searchParams.get('id') || 'google';
    const client = await googleClient(id);
    if (!client) return page(res, 400, 'No Google client: take over the sign-in from Dot first, or add the client in Dot\'s settings.');
    const state = randomUUID();
    googleStates.set(state, { id, client, expires: Date.now() + 10 * 60_000 });
    res.writeHead(302, { Location: googleAuthUrl({ clientId: client.client_id, redirectUri: redirectUri(), state }) });
    return res.end();
  }
  // callback
  const pending = googleStates.get(url.searchParams.get('state') || '');
  googleStates.delete(url.searchParams.get('state') || '');
  if (!pending || pending.expires < Date.now()) return page(res, 400, 'This sign-in expired. Start it again in Atlas.');
  if (url.searchParams.get('error')) return page(res, 400, 'Google said: ' + url.searchParams.get('error'));
  const r = await fetch(GOOGLE_TOKEN_URI, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: url.searchParams.get('code') || '', client_id: pending.client.client_id, client_secret: pending.client.client_secret, redirect_uri: redirectUri(), grant_type: 'authorization_code' }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.refresh_token) return page(res, 400, `Google gave no lasting sign-in (${data.error || r.status}). If it says redirect_uri_mismatch, add ${redirectUri()} to the client's redirect URIs in the Google Cloud console.`);
  let email = '';
  try { email = (await (await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { Authorization: 'Bearer ' + data.access_token } })).json()).emailAddress || ''; } catch {}
  await storeSecret(pending.id, { type: 'google', ...pending.client, refresh_token: data.refresh_token, scope: data.scope || '', email }, 'atlas: signed in to Google');
  res.writeHead(302, { Location: '/#connections' });
  return res.end();
}

/* ---------- Data home and the apps run here ---------- */

async function dataRoute(p, url, req, res) {
  const body = async () => { const t = await readBody(req); return t ? JSON.parse(t) : {}; };
  try {
    if (p.startsWith('/api/echo/') && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(res, 403, { error: 'cross-origin request' });
    if (['/api/echo/diff', '/api/echo/revision', '/api/echo/dirty'].includes(p) && !privateRequest(req))
      return send(res, 403, { error: 'Private Echo client required' });
    if (p === '/api/echo/tree' && req.method === 'GET') return send(res, 200, await publishedEcho(echoCache));
    if (req.method === 'GET' && ['/api/echo/revision','/api/echo/diff'].includes(p))
      return send(res, 200, await readEchoChanges(echoCache,url));
    if (p === '/api/echo/file' && req.method === 'GET') return send(res, 200, await publishedEcho(echoCache, url.searchParams.get('path') || ''));
    if (p.startsWith('/api/echo/')) {
      if (!echo) return send(res, 503, { error: 'Echo requires the Atlas data home' });
      if (p === '/api/echo/dirty' && req.method === 'POST') return send(res, 202, echo.changed());
      if (p === '/api/echo/update' && req.method === 'POST') return send(res, 200, await echo.run());
      if (p === '/api/echo/status' && req.method === 'GET') return send(res, 200, echo.status);
      if (p === '/api/echo/settings') {
        if (req.method === 'PUT') {
          if (process.env.ATLAS_ECHO_INTERVAL_MINUTES !== undefined) return send(res, 409, { error: 'interval set by ATLAS_ECHO_INTERVAL_MINUTES' });
          const { intervalMinutes } = await body();
          if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 35790) return send(res, 400, { error: 'intervalMinutes must be an integer from 1 to 35790' });
          const file = path.join(DATA, 'config.json');
          const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
          config.echoIntervalMinutes = intervalMinutes;
          writeFileSync(file + '.tmp', JSON.stringify(config, null, 2));
          renameSync(file + '.tmp', file);
          echo.setIntervalMinutes(intervalMinutes);
        } else if (req.method !== 'GET') return send(res, 405, { error: 'use GET or PUT' });
        return send(res, 200, { intervalMinutes: echo.status.intervalMinutes });
      }
      return send(res, 405, { error: 'unsupported Echo operation' });
    }
    if (p === '/api/data/echo') {
      if (!echo) return send(res, 503, { error: 'Echo requires the Atlas data home' });
      if (req.method === 'GET') return send(res, 200, echo.status);
      if (req.method === 'POST') return send(res, 200, await echo.run());
      return send(res, 405, { error: 'use GET or POST' });
    }
    if (p === '/api/data' && req.method === 'GET') {
      if (runner) await Promise.all(runner.list().map((a) => runner.health(a.name)));
      return send(res, 200, { home: home ? home.status : null, apps: runner ? runner.list() : [], deploy: runner ? runner.status.deploy : null, repo: PROJECT_REPO || null });
    }
    if (p === '/api/data/history' && req.method === 'GET') {
      if (!homeReady) return send(res, 400, { error: 'no data home on this machine' });
      return send(res, 200, { history: await home.history(url.searchParams.get('app') || '') });
    }
    if (p === '/api/data/save' && req.method === 'POST') {
      if (!homeReady) return send(res, 400, { error: 'no data home on this machine' });
      const sha = await home.save((await body()).message || '');
      if (sha) echo?.changed();
      return send(res, 200, { ok: true, sha, same: !sha });
    }
    if (p === '/api/data/restore' && req.method === 'POST') {
      if (!homeReady) return send(res, 400, { error: 'no data home on this machine' });
      const { app, commit } = await body();
      if (app === 'lyra' && lyraManaged) return send(res,409,{ error: 'Use the exact Lyra handover revision to restore' });
      return await transfers.localWrite(app, async () => {
        const ours = runner?.has(app);
        if (ours) await runner.stop(app);
        try {
          const sha = await home.restore(String(app || ''), String(commit || ''));
          if (app === 'atlas') setTimeout(() => shutdown(RESTART_CODE), 500);
          return send(res, 200, { ok: true, sha, restarted: ours || app === 'atlas' });
        } finally { if (ours) await runner.restart(app); }
      });
    }
    if (p === '/api/data/merge' && req.method === 'POST') {
      // Only a local repo on this machine (scripts/mnemo-sync.mjs hands over its rewritten copy of brain).
      if (!homeReady) return send(res, 400, { error: 'no data home on this machine' });
      const { from, ref, message } = await body();
      if (!from || !path.isAbsolute(String(from)) || !existsSync(path.join(String(from), '.git'))) return send(res, 400, { error: 'from must be a local git repo' });
      if (!/^[A-Za-z0-9._/-]{1,100}$/.test(String(ref || ''))) return send(res, 400, { error: 'bad ref' });
      const sha = await home.mergeFrom(String(from), String(ref), String(message || ''));
      if (sha) echo?.changed();
      return send(res, 200, { ok: true, sha, same: !sha });
    }
    if (p === '/api/run/open-desktop' && req.method === 'POST') {
      if (req.headers['content-type'] !== 'application/json') return send(res, 415, { error: 'JSON required' });
      const { id } = await body();
      const app = (await readRegistry()).apps.find(a => a.id === id);
      const here = await selfDevice();
      const installed = app?.installs?.some(i => i.desktop && i.device === here) && localManifest(app)?.local?.installed;
      if (!installed || !existsSync(expandEnv(installed))) return send(res, 404, { error: 'Desktop app not installed here' });
      const child = spawn(expandEnv(installed), [], { detached: true, stdio: 'ignore' });
      await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
      child.unref();
      return send(res, 200, { ok: true });
    }
    const rm = /^\/api\/run\/([a-z0-9-]+)\/(start|restart)$/.exec(p);
    if (rm && req.method === 'POST') {
      if (!transfers.permitsRun(rm[1])) return send(res, 409, { error: 'Handover owns this app' });
      if (instance && rm[2] === 'start' && preparedApps.has(rm[1])) {
        await transfers.localWrite(rm[1], async () => {
          await runner.add(rm[1]);
          preparedApps.delete(rm[1]);
          saveRunList();
        });
        return send(res,200,{ok:true});
      }
      if (!runner?.has(rm[1])) return send(res, 404, { error: 'not run by Atlas here' });
      if (rm[2] === 'start' && !['stopped', 'crashed'].includes(runner.list().find(a => a.name === rm[1])?.state))
        return send(res, 409, { error: 'App state changed. Check its current status.' });
      await transfers.localWrite(rm[1], () => runner.restart(rm[1]));
      return send(res, 200, { ok: true });
    }
    if (p === '/api/run/deploy' && req.method === 'POST') {
      if (!runner) return send(res, 404, { error: 'nothing is run by Atlas here' });
      const result = await runner.deploy();
      updateDesktopApps().catch((e) => log('desktop:', e.message)); // a build takes minutes: not awaited
      return send(res, 200, { result, deploy: runner.status.deploy, desktop: desktopStatus });
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    return send(res, e.statusCode || 400, { error: String(e.message || e) });
  }
}

/* ---------- Repo leases: who may work in which repo (leases.mjs) ---------- */

const leases = createLeases({ file: path.join(DATA, 'leases.json'), strict: directorPeers.length > 0, log });
setInterval(() => scheduleShared(() => leases.sweep()), 10_000).unref();
async function directorReady() {
  if (!homeReady) throw new Error('Configured data home required for director handover');
  if (leases.list().repos.length) throw new Error('Active or queued repository leases block handover');
  if ([...jobs.values()].some(j => j.state === 'running')) throw new Error('Atlas job in progress');
  const hestiaBase = process.platform === 'win32' ? process.env.LOCALAPPDATA || path.join(os.homedir(),'AppData','Local')
    : process.platform === 'darwin' ? path.join(os.homedir(),'Library','Application Support')
    : process.env.XDG_DATA_HOME || path.join(os.homedir(),'.local','share');
  const state = director.status();
  const moved = state.pending?.from === directorDevice && await hestiaMovedToTarget({
    device:directorDevice, target:state.pending.to, record:transfers.records().hestia,
    worker:runner?.transfer.inspect('hestia'), owner:ownerLedger?.snapshot().owners.hestia,
    report:id => requestTransfer(id,'routes',{publish:false}),
  });
  const hestiaHomes = new Set([path.join(HOME_DIR,'apps','hestia')]);
  const profile = runnerDataDir('hestia');
  for (const dir of [profile, MIRRORS.hestia?.from, process.env.APP_AI_DATA || path.join(hestiaBase,'app-ai')])
    if (dir && !(moved && path.resolve(dir) === path.resolve(profile))) hestiaHomes.add(dir);
  async function occupied(dir, depth) {
    const entries = await fs.readdir(dir,{withFileTypes:true}).catch(e => { if(e.code === 'ENOENT') return []; throw e; });
    for (const entry of entries) {
      if (!depth && entry.name === '_merge') continue; // Hestia keeps its detached merge checkout between turns.
      if (!depth || !entry.isDirectory() || await occupied(path.join(dir,entry.name),depth-1)) return true;
    }
    return false;
  }
  for (const hestia of hestiaHomes) {
    let config = {};
    try { config = JSON.parse(await fs.readFile(path.join(hestia,'config.json'),'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (await occupied(config.worktreesDir || path.join(hestia,'worktrees'),2)) throw new Error('Hestia worktrees block director handover');
  }
}

async function leasesRoute(p, req, res) {
  // Editing rights are for the apps on this machine only.
  if (!/^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress || '')) return send(res, 403, { error: 'leases are local only' });
  let body = {};
  if (req.method === 'POST') { try { const t = await readBody(req); body = t ? JSON.parse(t) : {}; } catch { return send(res, 400, { error: 'not JSON' }); } }
  const r = leaseRoute(leases, req.method, p, body);
  return send(res, r.code, r.body);
}

let shuttingDown = false;
// Stops the apps Atlas runs, saves the data, and exits: code 75 = start again (run.cmd), 0 = stopped.
async function shutdown(code = 0, reason = '', deployment) {
  if (shuttingDown) return;
  shuttingDown = true;
  echo?.stop();
  // Deployment and Echo can overlap. Let the active
  // publication settle before taking its workers and relays offline.
  if (code === RESTART_CODE && echo?.status.running) {
    let timer;
    await Promise.race([echo.drain(), new Promise(resolve => {
      timer = setTimeout(resolve, 240_000);
    })]);
    clearTimeout(timer);
  }
  stopEchoWatch?.();
  stopHubWatch?.();
  stopPairedWatch?.();
  for (const socket of workerSockets.keys()) socket.destroy();
  await relays.close().catch(error => log('relay:',error.message));
  log(`stopping${reason ? ' (' + reason + ')' : ''}`);
  // Let supervised workers use their full 120-second drain window on deploy.
  const force = setTimeout(() => process.exit(code), code === RESTART_CODE ? 135_000 : 25_000);
  try {
    if (runner) await runner.stopAll(deployment);
    if (homeReady && active()) await director.run(() => code === RESTART_CODE ? home.tick() : home.save('shutdown'));
  } catch (e) { log('stopping:', e.message); }
  clearTimeout(force);
  process.exit(code);
}

/* ---------- Client apps (Odysseus) sync their items and device files through Atlas: clientsync.mjs ---------- */

const clientSync = homeReady ? (await import('./clientsync.mjs')).createClientSync({ dir: home.dir, folderFor: home.folderFor, log,
  onChange: app => { if (app === 'odysseus') echo?.changed(); } }) : null;
const syncRoute = (req, res, p) => (clientSync ? clientSync.handle(req, res, p) : send(res, 503, { error: 'no data home on this machine' }));

// Only these data contracts may cross the paired control channel.
const sharedPath = p => /^\/api\/(?:leases(?:\/|$)|sync\/|echo\/|brain\/areas$|registry$|data\/(?:echo|save|history)$)/.test(p);
async function forwardShared(msg) {
  const {method,url,body} = msg;
  if (!['GET','POST','PUT','DELETE'].includes(method) || typeof url !== 'string' || !url.startsWith('/api/')
    || !sharedPath(new URL(url,'http://localhost').pathname) || typeof body !== 'string') throw new Error('Unsupported shared request');
  const req = Object.assign(Readable.from([Buffer.from(body,'base64')]), {url,method,headers:{host:'localhost','content-type':'application/json'}, socket:{remoteAddress:'127.0.0.1'}});
  const result = {};
  await director.run(() => handle(req,{writeHead(code,headers){result.code=code; result.type=headers['Content-Type'];},
    end(data){result.body=Buffer.from(data ?? '').toString('base64');}}));
  return result;
}
async function control(req,res) {
  const p = new URL(req.url,'http://localhost').pathname;
  try {
    // Named Serve routes carry authenticated peer traffic only. Admin
    // controls stay on localhost, even when both devices use one account.
    if (instance && !privateRequest(req) && p !== '/api/hub/identity' && !p.startsWith('/api/handovers/peer/'))
      return send(res,403,{error:'Open Atlas on localhost'});
    if (workspace && privateRequest(req) && p === '/api/instance/startup') {
      if (req.headers.origin !== 'http://'+req.headers.host || req.method !== 'POST' ||
          req.headers['content-type'] !== 'application/json') return send(res,403,{error:'Use the local Atlas dashboard'});
      const {enabled} = JSON.parse(await readBody(req,256));
      if (typeof enabled !== 'boolean') throw Error('Choose a startup setting');
      await manageStartup(enabled ? 'enable' : 'disable');
      return send(res,200,{enabled:await bootStatus(true)});
    }
    if (provisioning && req.method !== 'GET' && req.method !== 'HEAD' && p !== '/api/handovers/peer/identify')
      return send(res,409,{error:'Destination Atlas is preparing its service restart'});
    if (p === '/api/repo-locations' || p === '/api/repo-locations/open') {
      const origin = 'http://' + req.headers.host;
      if (!privateRequest(req) || (req.headers.origin && req.headers.origin !== origin) ||
          req.headers['sec-fetch-site'] === 'cross-site') return send(res,403,{error:'Use the local Atlas dashboard'});
      if (p === '/api/repo-locations/open') {
        if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
          return send(res,403,{error:'Local dashboard required'});
        try {
          const body = JSON.parse(await readBody(req,256));
          if (!await locations.open(body.id)) return send(res,404,{error:'Folder unavailable on this device'});
          return send(res,200,{ok:true});
        } catch { return send(res,400,{error:'Could not open this folder'}); }
      }
      if (req.method !== 'GET') return send(res,405,{error:'GET required'});
      const peer = new URL(req.url,'http://localhost').searchParams.get('device');
      if (!peer) return send(res,200,{...await repoReport(),peers:directorPeers,canOpen:locations.canOpen,
        mnemoPort:relays.port('mnemo') || runner?.list().find(row=>row.name==='mnemo' && row.state==='up')?.port || null});
      if (!directorPeers.includes(peer)) return send(res,404,{error:'Unknown device'});
      try {
        const report = await directorTransport.request(peer,'repo-locations',{});
        if (report.device === peer && report.repos) return send(res,200,report);
      } catch { /* never expose transport diagnostics or credentials */ }
      return send(res,503,{error:'Device unavailable'});
    }
    if (p === '/api/workspace-model') {
      if (!privateRequest(req) || (req.method !== 'GET' && req.headers.origin !== 'http://' + req.headers.host))
        return send(res,403,{error:'Use the local Atlas dashboard'});
      if (!['GET','POST'].includes(req.method)) return send(res,405,{error:'GET or POST required'});
      const msg = req.method === 'POST' ? JSON.parse(await readBody(req,1024)) : {};
      if (req.method === 'POST' && !['','codex','claude'].includes(msg?.provider))
        return send(res,400,{error:'Unknown workspace AI'});
      return send(res,200,await model.sync(msg));
    }
    if (p === '/api/chatgpt/assignment') {
      if (req.method !== 'GET' || !privateRequest(req) ||
          ['origin','referer','sec-fetch-site','cookie'].some(key => req.headers[key] !== undefined))
        return send(res,403,{error:'Private Hestia client required.'});
      return send(res,200,{id:await chatgpt.requireReady(await chatgpt.policy())});
    }
    if (p === '/api/chatgpt') {
      const origin = 'http://' + req.headers.host;
      if (!privateRequest(req) || req.headers['sec-fetch-site'] === 'cross-site' ||
          (req.headers.origin && req.headers.origin !== origin))
        return send(res,403,{error:'Use the local Atlas dashboard.'});
      if (req.method === 'GET') return send(res,200,{
        ...await chatgpt.policy(), device:await localDevice(), peers:chatgptPeers(),
      });
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
        return send(res,403,{error:'Use the local Atlas dashboard.'});
      const change = JSON.parse(await readBody(req,2048));
      if (['login','logout','status'].includes(change.action))
        return send(res,200,await chatgptDevice(change.device,change.action,change.id));
      if (change.action === 'remove') {
        // A registered peer must confirm logout before removal. On failure
        // keep the assignment visible so the user can repair and retry.
        await Promise.all([await localDevice(),...chatgptPeers()].map(id => chatgptDevice(id,'logout',change.id)));
      }
      return send(res,200,await chatgpt.policy(change));
    }
    if (p === '/api/director' && req.method === 'GET') {
      const state = director.status();
      if (state.phase === 'stable' && !state.active && directorPeers.length > 1) state.owner = await currentDirector();
      return send(res,200,state);
    }
    if (p === '/api/data/merge' && req.method === 'POST') {
      if (!privateRequest(req) || ['origin','referer','sec-fetch-site','sec-fetch-dest','cookie'].some(key => req.headers[key] !== undefined) ||
          !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
        return send(res,403,{error:'Private JSON vault client required'});
      const peer = CONFIG.bootstrapStandby;
      if (peer && !directorPeers.length) {
        const row = transfers.records().hestia;
        if (!autoPaired(peer) || row?.phase !== 'here' || row.from !== peer || !ownsRunningApp('hestia'))
          return send(res,403,{error:'A running Hestia handed over by the data Director is required'});
        const input = JSON.parse(await readBody(req,8192));
        return await transfers.localWrite('hestia',async () => {
          const status = await run('tailscale',['status','--json']);
          if (!status.ok || !sameAccountLogin(JSON.parse(status.out),peer))
            return send(res,403,{error:'Reconnect both personal devices to the same Tailscale account'});
          const packet = await exportVault(runnerDataDir('hestia'),input);
          if (transfers.records().hestia?.id !== row.id || !ownsRunningApp('hestia'))
            return send(res,409,{error:'Hestia ownership changed. Refresh the vault before retrying.'});
          try {
            const result = await requestTransfer(peer,'vault-merge',{transfer:row.id,packet});
            if (result?.ok !== true) throw Error('Missing receipt');
            return send(res,200,result);
          } catch (error) {
            if (error.peerStatus && error.peerStatus < 500) throw error;
            // Hestia treats "no data home" as a transient outage and retains
            // the commit until origin/main confirms it, even on a lost reply.
            return send(res,400,{error:'No data home reachable. Reconnect the original Atlas Director. Hestia will retry.'});
          }
        });
      }
    }
    if (p === '/api/athena/context' && req.method === 'POST') {
      if (!privateRequest(req) || ['origin','referer','sec-fetch-site','cookie'].some(key => req.headers[key] !== undefined)
          || req.headers['content-type'] !== 'application/json') return send(res,403,{error:'Private Athena client required'});
      const owner = CONFIG.bootstrapStandby;
      const row = transfers.records().athena;
      if (!owner || directorPeers.length || !autoPaired(owner) || row?.from !== owner || !['here','starting'].includes(row.phase))
        return send(res,409,{error:'No active Athena handover'});
      const {query} = JSON.parse(await readBody(req,4096));
      const result = await requestTransfer(owner,'echo-context',{app:'athena',transfer:row.id,query});
      return send(res,200,result);
    }
    // Standby services have no Director authority. Permit private Echo
    // client operations while an app from this publisher runs here.
    if (CONFIG.bootstrapStandby && !directorPeers.length && autoPaired(CONFIG.bootstrapStandby) &&
        ((req.method === 'GET' && ['/api/echo/revision','/api/echo/diff'].includes(p)) ||
         (req.method === 'POST' && p === '/api/echo/dirty'))) {
      if (!privateRequest(req) || req.headers.origin) return send(res,403,{error:'Private Echo client required'});
      const dirty = req.method === 'POST';
      const app = dirty ? JSON.parse(await readBody(req,1024)).source : undefined;
      const owner = CONFIG.bootstrapStandby;
      const record = Object.values(transfers.records()).find(row => row.from === owner &&
        ['here','starting'].includes(row.phase) && (dirty ? row.app === 'hestia' && row.app === app : true));
      if (!record) return send(res,409,{error:'No active handover for Echo'});
      const result = await requestTransfer(owner,dirty ? 'echo-dirty' : 'echo-read',
        {app:record.app,transfer:record.id,url:req.url});
      return send(res,dirty ? 202 : 200,result);
    }
    if (director.status().phase === 'inactive' && (sharedPath(p) || p.startsWith('/api/director/'))) return send(res,409,{error:director.status().reason});
    if (p.startsWith('/api/director/')) {
      if (req.method !== 'POST' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(res,405,{error:'JSON POST required'});
      const op = p.split('/').pop();
      if (p === '/api/director/peer/' + op) {
        const id = directorTransport.authenticate(req);
        if (!id) return send(res,403,{error:'Paired device required'});
        const msg = JSON.parse(await readBody(req, op === 'shared' ? 23 << 20 : 2 << 20));
        if (op === 'repo-locations') return send(res,200,await repoReport());
        if (op === 'workspace-model') return send(res,200,await model.receive(msg));
        if (op === 'chatgpt-policy') return send(res,200,await chatgpt.receive(msg));
        if (appIntegration?.operations.includes(op)) return send(res,200,await appIntegration.receive(id,op,msg));
        if (op === 'record-installs') {
          await director.run(async () => {
            const reg = await readRegistry();
            for (const {id:appId,port,desktop} of msg.installs) {
              const app = reg.apps.find(a => a.id === appId);
              if (!app || (!desktop && !(Number.isInteger(port) && port > 0 && port <= 65535))) throw new Error('Invalid peer install');
              const entry = {device:id, managed:true, local:true, ...(desktop ? {desktop:true,url:''} : {port,url:'http://127.0.0.1:'+port+'/'})};
              app.installs = [...(app.installs || []).filter(i => i.device !== id),entry];
            }
            await writeRegistry(reg,'atlas: installs on ' + id);
          });
          return send(res,200,{ok:true});
        }
        if (op === 'shared') return send(res,200,await forwardShared(msg));
        if (op === 'registry') return send(res,200,await director.run(() => store.read()));
        if (op === 'move' || op === 'retry') return send(res,200,await (op === 'move' ? director.move(msg.target) : director.retry()));
        return send(res,200,await director.receive(id,op,msg));
      }
      if (!privateRequest(req) || req.headers.origin !== 'http://' + req.headers.host) return send(res,403,{error:'Local dashboard required'});
      if (!['/api/director/move','/api/director/retry'].includes(p)) return send(res,404,{error:'Unknown director operation'});
      const msg = JSON.parse(await readBody(req));
      const state = director.status();
      const source = state.pending?.from ?? (op === 'retry' ? state.receipt?.from : null) ?? await currentDirector();
      if (source !== directorDevice) await directorTransport.request(source,op,msg);
      else if (op === 'move') await director.move(msg.target);
      else await director.retry();
      return send(res,200,director.status());
    }
    if (sharedPath(p)) {
      if (!active()) {
        const owner = await currentDirector();
        if (owner === directorDevice) return send(res,409,{error:'Director is draining'});
        if (!privateRequest(req) || (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))
          return send(res,403,{error:'Private request required'});
        const chunks = []; let size = 0;
        for await (const chunk of req) {
          size += chunk.length; if (size > 16 << 20) throw new Error('Shared request too large');
          chunks.push(chunk);
        }
        const reply = await directorTransport.request(owner,'shared',{method:req.method,url:req.url,body:Buffer.concat(chunks).toString('base64')});
        res.writeHead(reply.code,{'Content-Type':reply.type}); return res.end(Buffer.from(reply.body,'base64'));
      }
      return await director.run(() => handle(req,res));
    }
    if (/^\/api\/(?:conn\/|install$|uninstall$|data\/(?:restore|merge)$)/.test(p)) return await director.run(() => handle(req,res));
    return await handle(req,res);
  } catch(e) { if (!res.headersSent) send(res,409,{error:e.message}); }
}
async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  if (p === '/api/hub/identity' && req.method === 'GET') {
    const self = (await tailscale()).devices.find(d => d.self);
    if (!self?.dns) return send(res,503,{error:'Tailscale identity unavailable'});
    const device = await localDevice();
    const source = url.searchParams.get('source'), nonce = url.searchParams.get('nonce');
    if (source && Object.hasOwn(configuredPeers,source) && !originalHttpPeers.has(source) && /^[a-f0-9-]{36}$/.test(nonce))
      res.setHeader('X-Atlas-Route-Proof',routeProof(peerToken(configuredPeers[source]),source,device,nonce));
    return send(res,200,{protocol:instance ? 'atlas-instance-v1' : 'atlas-hub-v1',device,dns:self.dns});
  }
  if (p === '/api/gmail-access' || p.startsWith('/api/gmail-access/')) {
    if (!gmailAccess) return send(res, 503, { error: 'Local Gmail access unavailable' });
    return gmailAccessRoute(gmailAccess, req, res, p, server.address().port, readBody, send);
  }
  if (lyraManaged && p.startsWith('/api/apps/lyra/')) return lyraRoutes.handle(req,res);
  if (appIntegration && p.startsWith('/api/apps/')) return appIntegration.routes.handle(req,res);
  if (p === '/api/discovery' || p.startsWith('/api/discovery/')) {
    return discoveryRoute(req,res,p,async () => {
      await refreshProxies();
      const apps = appIntegration
        ? (await appIntegration.routes.directory().catch(() => ({ apps: {} }))).apps
        : localDirectory(await routingRegistry(), await localDevice(), server.address().port, transfers.records(), peerServices);
      if (lyraManaged) delete apps.lyra;
      for (const app of transferApps) {
        const port = relays.port(app);
        if (proxyOwner(app)) {
          if (port) apps[app] = localUrl(port);
          else delete apps[app];
        } else if (ownsRunningApp(app)) {
          apps[app] = localUrl(runner.list().find(row => row.name === app).port);
        }
      }
      return {apps,cached:false};
    });
  }

  if (p === '/api/handovers' && req.method === 'GET') return send(res, 200, await handoverState());
  if (p.startsWith('/api/handovers/')) {
    if (instance && existsSync(path.join(DATA,'company.local.json')))
      return send(res,409,{error:'Company pilot requires a standalone server'});
    const relay = p === '/api/handovers/peer/relay';
    if (req.method !== 'POST' || (!relay && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')))
      return send(res, 405, { error: 'JSON POST required' });
    try {
      if (['/api/handovers/peer/bootstrap','/api/handovers/peer/identify','/api/handovers/peer/provision'].includes(p)) {
        const id = req.headers['x-atlas-device'];
        if (!privateRequest(req) || req.headers.origin ||
            req.headers.authorization !== 'Bearer ' + loopbackToken)
          return send(res,403,{error:'Trusted local SSH bootstrap required'});
        const msg = JSON.parse(await readBody(req));
        let local = await localRouteReport();
        const remote = (await tailscale()).devices.find(d => !d.self && d.online && d.id === id);
        const url = new URL(msg.source);
        if (!remote?.dns || !isPeerHub(url,remote.dns) || msg.target !== local.device ||
            msg.dns !== local.dns || PROJECT_REPO && !existsSync(path.join(PROJECT_REPO,'apps','atlas','server.mjs')))
          throw new Error('Cannot verify installed Atlas checkout, peer identity and private Hub routes');
        const [checkout,data] = await Promise.all([PROJECT_REPO ? fs.realpath(PROJECT_REPO) : null,fs.realpath(DATA)]);
        if (checkout !== msg.paths?.checkout || data !== msg.paths?.data)
          throw new Error('SSH and running Atlas disagree on checkout or data path');
        if (CONFIG.instance || msg.workspace) {
          const w = msg.workspace;
          if (!CONFIG.instance || !w || w.name !== CONFIG.instance || CONFIG.bootstrapStandby !== id ||
              (w.branch ?? 'main') !== (CONFIG.appBranch ?? 'main') || w.appRepo !== CONFIG.appRepo || w.dataHome !== CONFIG.dataHome || w.echoRepo !== CONFIG.echoRepo ||
              !transferSecrets.state.available || transferSecrets.state.recipient !== w.recipient)
            throw Error('Workspace or transfer identity mismatch');
        }
        const instance = createHash('sha256').update(JSON.stringify([local.device,local.dns,checkout,data,loopbackToken])).digest('hex');
        if (p.endsWith('/identify')) return send(res,200,{device:local.device,dns:local.dns,instance,
          runtimeConfigured:local.runtimeConfigured,runtimeReady:local.runtimeReady});
        if (instance !== msg.instance) throw new Error('Remote Atlas instance changed during setup');
        if (p.endsWith('/provision')) {
          if (local.runtimeConfigured || provisioning) throw new Error('Destination runtime changed or setup is in progress');
          if (RUN.length || leases.list().repos.length || [...jobs.values()].some(j => j.state === 'running') ||
              Object.values(transfers.records()).some(r => !['here','away'].includes(r.phase)))
            throw new Error('Active runner configuration, work or handover prevents destination restart');
          provisioning = true;
          try {
            if (active()) await directorReady();
            const registeredUnit = CONFIG.director?.serviceUnit || CONFIG.lyraPeer?.serviceUnit;
            let unit = registeredUnit || 'atlas.service';
            try { await verifyDirectorService({root:ROOT,run,unit}); }
            catch (error) {
              if (process.platform !== 'linux' || registeredUnit) throw error;
              unit = 'app-atlas.service';
              await verifyDirectorService({root:ROOT,run,unit});
            }
            const targetSecrets = createSecrets();
            await targetSecrets.init();
            const decoded = await targetSecrets.decrypt(msg.contract?.sealed);
            if (decoded.device !== local.device || decoded.source !== id ||
                !/^[a-f0-9-]{36}$/.test(decoded.bootstrap)) throw new Error('Invalid shared credential challenge');
            if (decoded.recipient !== targetSecrets.state.recipient)
              throw new Error('Destination encrypts to a different transfer recipient');
            const config = await fs.readFile(path.join(DATA,'config.json'),'utf8').then(JSON.parse).catch(error => {
              if (error.code !== 'ENOENT') throw error;
              return {};
            });
            await provisionPeerRuntime({data,root:ROOT,repo:PROJECT_REPO,configuredHome:HOME_REPO,homeDir:HOME_DIR,
              config,source:id,device:local.device,contract:msg.contract,serviceUnit:unit});
            const restart = () => {
              res.off('finish',restart);
              res.off('close',restart);
              setImmediate(() => shutdown(RESTART_CODE,'peer setup'));
            };
            if (res.destroyed) restart();
            else res.once('finish',restart).once('close',restart);
            return send(res,200,{proof:createHash('sha256').update(decoded.bootstrap).digest('hex')});
          } catch (error) { provisioning = false; throw error; }
        }
        if (originalHttpPeers.has(id)) throw new Error('Existing peer configuration requires matching credentials');
        local = await ensurePublished('atlas');
        const contribution = pairing.token(id);
        pairing.pair(id,url.href,pairCredential(local.device,contribution,id,msg.contribution),true);
        loadPair(id);
        return send(res,200,{device:local.device,url:local.services.atlas,contribution});
      }
      const peerRoute = /^\/api\/handovers\/peer\/(chatgpt-policy|chatgpt-device|vault-merge|hestia-google|echo-source|echo-context|echo-read|echo-dirty|enroll-lyra|relay|routes|prepare|activate|return|status|idle|instances|stage-install|lyra-health|prepare-lyra|request-lyra|request-app|inspect-lyra|adopt-lyra|reconcile-lyra|finish-lyra)$/.exec(p);
      if (peerRoute) {
        const id = req.headers['x-atlas-device'];
        if (req.headers.origin || !peerIds().includes(id)) return send(res, 403, { error: 'Trusted peer required' });
        const sshLocal = sshPeers.has(id) && privateRequest(req) && req.headers.authorization === 'Bearer ' + loopbackToken;
        if (!sshLocal && !validHttpPeer(req,id)) return send(res,403,{error:'Trusted peer required'});
        if (relay) {
          const app = req.headers['x-atlas-service'];
          if (sshLocal) return send(res,403,{error:'Paired HTTP peer required'});
          const {port,status,error} = await relayTarget(app,id,res);
          if (!port) return send(res,status,{error});
          const login = req.headers['tailscale-user-login'];
          const origin = app === 'chronos' ? (transferredEnv.get(app)?.CHRONOS_PUBLIC_ORIGIN || process.env.CHRONOS_PUBLIC_ORIGIN) : null;
          return forwardToWorker(req,res,{port,login,origin});
        }
        if (peerRoute[1] === 'vault-merge') {
          if (sshLocal || directorPeers.length || !autoPaired(id) || !active() || !homeReady)
            return send(res,403,{error:'A paired original Atlas Director with a ready data home is required'});
          const status = await run('tailscale',['status','--json']);
          const login = status.ok && sameAccountLogin(JSON.parse(status.out),id);
          if (!login || login !== req.headers['tailscale-user-login'])
            return send(res,403,{error:'Matching personal devices required'});
          const {transfer,packet} = JSON.parse(await readBody(req,VAULT_LIMIT));
          return await transfers.withRemoteOwner('hestia',id,transfer,() => director.run(async () => {
            let sha;
            try { sha = await acceptVault(home,packet); }
            catch (error) {
              const reason = error.message.startsWith('Hestia vault:') ? error.message :
                'The Director cannot merge this vault update. Check the original device’s data home and resolve conflicts before retrying.';
              return send(res,409,{error:reason});
            }
            if (sha) echo?.changed();
            return send(res,200,{ok:true,sha,same:!sha});
          }));
        }
        const message = JSON.parse(await readBody(req));
        if (peerRoute[1].startsWith('chatgpt-')) {
          if (!chatgptPeers().includes(id)) return send(res,403,{error:'Paired workspace device required.'});
          if (peerRoute[1] === 'chatgpt-policy') return send(res,200,await chatgpt.receive(message));
          return send(res,200,await localChatgpt(message.action,message.id));
        }
        if (peerRoute[1] === 'hestia-google') {
          const record = transfers.records().hestia;
          if (instance || sshLocal || !autoPaired(id) || record?.phase !== 'here' ||
              record.from !== id || record.id !== message.id || !ownsRunningApp('hestia'))
            return send(res,403,{error:'Current Hestia handover required'});
          const status = await run('tailscale',['status','--json']);
          const login = status.ok && sameAccountLogin(JSON.parse(status.out),id);
          if (!login || login !== req.headers['tailscale-user-login'])
            return send(res,403,{error:'Matching personal devices required'});
          return transfers.localWrite('hestia',async () => {
            try {
              const result = await acceptGoogle(runnerDataDir('hestia'),record,message.encrypted,secrets);
              return send(res,200,{status:result});
            } catch { return send(res,409,{error:'Could not accept Google connection'}); }
          });
        }
        if (peerRoute[1].startsWith('echo-')) {
          const {app,transfer} = message;
          const row = transfers.records()[app];
          if (!autoPaired(id) || !row || row.id !== transfer)
            return send(res,403,{error:'Current paired handover required'});
          if (peerRoute[1] === 'echo-source') {
            if (row.from !== id || row.phase !== 'here' || !ownsRunningApp(app) || !['hestia','hermes','ktesios',...projectedOwners].includes(app))
              return send(res,403,{error:'No active Echo source for this peer'});
            return send(res,200,await localEchoSource(app));
          }
          if (!active() || !echo || row.to !== id || !['sending','away'].includes(row.phase))
            return send(res,403,{error:'No active Echo consumer for this peer'});
          if (peerRoute[1] === 'echo-context') {
            if (app !== 'athena') return send(res,403,{error:'Athena handover required'});
            const {query} = message;
            if (typeof query !== 'string' || !query.trim() || query.length > 512)
              return send(res,400,{error:'Expected a short search query'});
            return send(res,200,await director.run(async () => {
              for (const dir of [contextRoot,path.join(contextRoot,'Core')]) {
                if (!(await fs.lstat(dir)).isDirectory()) throw Error('Mnemo Core unavailable');
              }
              contextVault.refresh({force:true});
              const results = contextVault.search(query,{layers:['Core'],limit:5})
                .map(({path,title,snippet})=>({path,title:title.slice(0,200),snippet}));
              return {results};
            }));
          }
          if (peerRoute[1] === 'echo-dirty') {
            if (!['hestia','hermes','ktesios',...projectedOwners].includes(app)) return send(res,403,{error:'Unknown Echo source'});
            return send(res,202,echo.changed());
          }
          const query = new URL(message.url,'http://localhost');
          return send(res,200,await director.run(() => readEchoChanges(echoCache,query)));
        }
        if (instance && peerRoute[1].includes('lyra')) throw Error('Separate Lyra pairing is unavailable for named workspaces');
        if (peerRoute[1] === 'enroll-lyra') {
          if (message.device !== await localDevice()) throw new Error('Lyra enrollment target disagrees');
          if (!runnerReady || !homeReady) throw new Error('Destination runner and shared data home must be ready');
          enrollLyra(message.device);
          await discoverPeerRoutes(id);
          return send(res,200,{device:message.device,enrolled:true,lyraInstalled:Boolean(localManifest({path:'apps/lyra'}))});
        }
        if (peerRoute[1] === 'routes') {
          if (message.publish && !supervised(message.publish)) throw new Error('Unsupported peer service');
          if (instance && message.verify) await discoverPeerRoutes(id);
          if (!message.publish) return send(res,200,await localRouteReport(id));
          const name = message.publish;
          const legacy = await destinationService(name,id);
          return send(res,200,await ensurePublished(name,id,legacy?.active));
        }
        if (['inspect-lyra','adopt-lyra','reconcile-lyra','finish-lyra'].includes(peerRoute[1])) {
          if (!installPeer(id)) return send(res, 403, {error:'Paired Atlas required for Lyra adoption'});
          return send(res, 200, await localLyraAdoption(id, peerRoute[1], message));
        }
        if (peerRoute[1] === 'stage-install') {
          if (!installPeer(id)) return send(res, 403, {error: 'Paired Atlas required for standby installation'});
          const result = await stageInstall(message.app);
          if (instance) { preparedApps.add(message.app); saveRunList(); }
          return send(res, 200, result);
        }
        if (peerRoute[1] === 'prepare-lyra') {
          await transfers.localWrite('lyra', () => requireLyra().prepare());
          return send(res, 200, lyra.status());
        }
        if (peerRoute[1] === 'lyra-health') return send(res, 200, await localLyraHealth());
        if (peerRoute[1] === 'request-app') {
          if (!installPeer(id) || !supportsTransferData(message.app) || !ownsRunningApp(message.app) ||
              (appIntegration && (await appIntegration.readOwners())[message.app] !== await localDevice()))
            throw new Error('Cannot confirm app ownership');
          return send(res, 200, await moveApp(message.app, id));
        }
        if (peerRoute[1] === 'request-lyra') {
          if (!requireLyra().mayRun()) throw new Error('Lyra is owned by another peer');
          return send(res, 200, await moveApp('lyra', id));
        }
        if (peerRoute[1] === 'instances') return send(res, 200, await localInstances());
        if (peerRoute[1] === 'idle') {
          if (!supervised(message.app) || !runnerReady) throw new Error('Cannot verify third device');
          const state = runner.transfer.inspect(message.app);
          const record = transfers.records()[message.app];
          if (state.supported && !state.running) {
            const app = (await readRegistry()).apps.find(entry => folderOf(entry) === message.app);
            if (!app || !localManifest(app)?.port) throw new Error('Cannot verify third device port');
            await checkWorkerPort(message.app, localManifest(app).port);
          }
          return send(res, 200, {idle:state.supported && !state.running && (!record || record.phase === 'away')});
        }
        if (peerRoute[1] === 'status') {
          const r = transfers.records()[message.app];
          if (!r || r.id !== message.id || r.from !== id) throw new Error('Unknown handover');
          return send(res, 200, {phase:r.phase});
        }
        if (peerRoute[1] === 'return') {
          if (!message.previous) return send(res, 400, { error: 'Prior handover required' });
          return send(res, 200, await moveApp(message.app, id, null, message.previous));
        }
        return send(res, 200, await transfers.receive(id, peerRoute[1], message));
      }
      if (!privateRequest(req) || req.headers.origin !== 'http://' + req.headers.host)
        return send(res, 403, { error: 'Local Atlas UI required' });
      if (p === '/api/handovers/acquire-lyra') {
        await requireLyra().preflight('target');
        return send(res, 200, await requestTransfer(await lyra.owner(), 'request-lyra', {}));
      }
      if (p === '/api/handovers/setup') {
        const options = JSON.parse(await readBody(req,2048));
        const {target} = options;
        if (!(await tailscale(true)).devices.some(d => !d.self && d.online && d.id === target))
          throw new Error('Choose an online Tailscale peer');
        try {
          const {lyraInstalled,...setup} = await setupPeer(target,options);
          if (lyraInstalled !== false && home && localManifest({path:'apps/lyra'})) {
            try {
              const adoption = await adoptExistingLyra(setup.device,undefined,true);
              if (adoption) setup.adoption = adoption;
            } catch (error) { setup.adoption = {error:error.message}; }
          }
          return send(res,200,setup);
        }
        catch (error) {
          setupState[target] = {verified:false, error:error.message};
          throw error;
        }
      }
      if (p === '/api/handovers/adopt-existing-lyra') {
        const {target,choice} = JSON.parse(await readBody(req));
        return send(res, 200, await adoptExistingLyra(target,choice));
      }
      if (p === '/api/handovers/prepare-peer') {
        const { target } = JSON.parse(await readBody(req));
        if (!httpPeers().includes(target) && (directorPeers.includes(target) || visibleHubs[target])) await setupPeer(target);
        if (!peerIds().includes(target)) throw new Error('Choose a paired device');
        return send(res, 200, await requestTransfer(target, 'prepare-lyra', {}));
      }
      if (p === '/api/handovers/publish-lyra') {
        await transfers.localWrite('lyra', () => requireLyra().tick());
        return send(res, 200, lyra.status());
      }
      if (p === '/api/handovers/prepare-local') {
        return await transfers.localWrite('lyra', async () => {
          await requireLyra().prepare();
          if (lyra.mayRun() && !runner.transfer.inspect('lyra').running) {
            await runner.add('lyra');
            await runner.transfer.verifyStarted('lyra');
            saveRunList();
          }
          return send(res, 200, lyra.status());
        });
      }
      if (p !== '/api/handovers/move') return send(res, 404, { error: 'Unknown handover request' });
      const { app, target, retry, bringBack, acquire } = JSON.parse(await readBody(req));
      if (app === 'hestia') {
        const controller = await hestiaController();
        if (controller) {
          if (codexPolicyEnabled() && assignedChatGPT(await chatgpt.policy()) !== 'existing')
            throw Error('Use an Atlas-managed Hestia installation to hand over a ChatGPT assignment.');
          return send(res, 200, await controller.move({target, acquire}));
        }
      }
      if (acquire) {
        const owner = app === 'lyra' ? await requireLyra().owner()
          : appIntegration ? (await appIntegration.readOwners())[app] : reportedOwner(app);
        if (!supervised(app) || !owner || owner !== acquire || !installPeer(owner) || transfers.records()[app])
          throw new Error('Handover has changed');
        if (app === 'lyra') await requireLyra().preflight('target');
        return send(res, 200, await requestTransfer(owner, app === 'lyra' ? 'request-lyra' : 'request-app', {app}));
      }
      if (bringBack) {
        const record = transfers.records()[app];
        if (!record || record.id !== bringBack) throw new Error('Handover has changed');
        const here = await localDevice();
        const outgoing = record.from === here && record.phase === 'away';
        const returning = record.to === here && ['prepared', 'applying', 'starting'].includes(record.phase);
        if (!outgoing && !returning) throw new Error('App cannot return in this state');
        return send(res, 200, await requestTransfer(outgoing ? record.to : record.from, 'return',
          { app, previous: outgoing ? record.id : record.previous }));
      }
      if (supervised(app) && !httpPeers().includes(target) && (directorPeers.includes(target) || visibleHubs[target]))
        await setupPeer(target);
      return send(res, 200, await moveApp(app, target, retry));
    } catch (error) { return send(res, 409, { error: error.message }); }
  }

  if (p.startsWith('/api/sync/')) {
    if (req.method === 'GET') return syncRoute(req, res, p);
    const app = decodeURIComponent(p.split('/')[3] || '');
    try { return await transfers.localWrite(app, () => syncRoute(req, res, p)); }
    catch (error) { return send(res, 409, { error: error.message }); }
  }
  if (p === '/api/brain/areas' && req.method === 'GET') {
    if (!homeReady) return send(res, 503, { error: 'no data home on this machine' });
    const areas = await (await import('./brainareas.mjs')).readAreas(home.dir);
    return areas ? send(res, 200, { areas }) : send(res, 404, { error: 'no brain in the data home (apps/mnemo)' });
  }

  if (p.startsWith('/api/data') || p.startsWith('/api/run/') || p.startsWith('/api/echo/')) return dataRoute(p, url, req, res);
  if (p === '/api/leases' || p.startsWith('/api/leases/')) return leasesRoute(p, req, res);

  const cm = /^\/api\/conn\/([a-z0-9-]+)\/(key|import|handover|takeback|forget)$/.exec(p);
  if (cm && req.method === 'POST') return connRoute(cm[1], cm[2], req, res);
  if ((p === '/api/conn/google/start' || p === '/api/conn/google/callback') && req.method === 'GET') return googleRoute(p, url, res);

  if (p === '/api/state' && req.method === 'GET') {
    const force = url.searchParams.has('refresh');
    if (force) await refreshRoutes(true);
    if (force) await refreshProxies();
    const [registry, live, runningInstances] = await Promise.all([
      readRegistry().catch(error => {
        if (!lyra) throw error;
        return { apps: shippedApps.filter(app => folderOf(app) === 'lyra'), connections: [], places: [] };
      }),
      liveState(force).catch(error => {
        if (!lyra) throw error;
        return { devices: [], repos: [], probes: {}, checks: {}, selfDevice: directorDevice, at: new Date().toISOString() };
      }),
      dashboardInstances(force).catch(error => { if (!lyra) throw error; return []; }),
    ]);
    const handovers = await handoverState();
    for (const row of runningInstances) {
      const app = folderOf(registry.apps.find(entry => entry.id === row.appId) || {}) || row.appId;
      if (handovers.owners[app] === row.device && Object.hasOwn(handovers.apps[app] || {},'url')) {
        const route = handovers.apps[app].url;
        // Peer inventory can predate activation. A verified local relay
        // remains usable even if the device has no direct Serve address.
        if (row.status !== 'running' && route && proxyOwner(app) === row.device &&
            relays.port(app) && route === localUrl(relays.port(app)) && await probe(route,app) === 'up')
          row.status = 'running';
        row.openUrl = row.status === 'running' ? route : null;
        row.previewUrl = null;
      }
    }
    const rows = privateRequest(req) ? runningInstances : runningInstances.map(row => ({
      ...row, openUrl: serviceUrl(row.openUrl, true), previewUrl: serviceUrl(row.previewUrl, true),
    }));
    return send(res, 200, { registry, live: { ...live, handovers, runningInstances: rows } });
  }
  if (p === '/api/registry' && req.method === 'PUT') {
    let reg;
    try { reg = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'not JSON' }); }
    if (!validRegistry(reg)) return send(res, 400, { error: 'registry has the wrong shape' });
    const msg = String(req.headers['x-atlas-message'] || '').replace(/[^\p{L}\p{N} .,:;'()@/+-]/gu, '').slice(0, 120);
    await writeRegistry(reg, 'atlas: ' + (msg || 'registry changed'));
    probes.clear();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/install' && req.method === 'POST') {
    let body; try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'not JSON' }); }
    const plan = await installPlan(body.app, body.device);
    if (!plan.app) return send(res, 404, { error: plan.error });
    if (!plan.installable) return send(res, 400, { error: plan.reason });
    if (instance && plan.kind === 'local') {
      const job = taskJob('Install ' + plan.app.name, async () => {
        const name = folderOf(plan.app);
        if (runner.has(name)) return;
        if (!await runner.installDependencies(name)) throw Error('App dependencies are unavailable');
        preparedApps.add(name);
        saveRunList();
        probes.clear();
      });
      return send(res,202,{job:job.id});
    }
    if (plan.kind === 'standby') {
      const name = folderOf(plan.app);
      const needsSetup = body.device !== await selfDevice() && !installPeer(body.device);
      if (needsSetup && (!privateRequest(req) || req.headers.origin !== 'http://'+req.headers.host))
        return send(res,403,{error:'Use the local Atlas dashboard to set up a peer'});
      const job = taskJob(`Prepare ${plan.app.name} on ${body.device}`, async line => {
        if (needsSetup) await setupPeer(body.device);
        const result = body.device === await selfDevice() ? await stageInstall(name)
          : await requestTransfer(body.device, 'stage-install', { app: name });
        if (!result.prepared || !Number.isInteger(result.port)) throw new Error('Target did not confirm preparation');
        if (instance) {
          await discoverPeerRoutes(body.device);
          return line('Prepared on '+body.device);
        }
        const reg = await readRegistry();
        const app = reg.apps.find(a => a.id === body.app);
        app.installs ||= [];
        if (!app.installs.some(i => i.device === body.device)) {
          app.installs.push({ device: body.device, local: true, managed: true, prepared: true, port: result.port, url: '' });
          await writeRegistry(reg, `atlas: prepared ${app.name} on ${body.device}`);
        }
        line('Prepared on ' + body.device);
      });
      return send(res, 202, { job: job.id });
    }
    const port = Number(body.port) || plan.manifest.port;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return send(res, 400, { error: 'bad port' });
    const script = installScript({ repo: plan.app.repo, path: plan.app.path, manifest: plan.manifest, port, about: plan.app.about });
    const job = startJob(`Install ${plan.app.name} on ${body.device}`, plan.target, script, async ({ servePort }, job) => {
      const reg = await readRegistry();
      const app = reg.apps.find((a) => a.id === body.app);
      const host = plan.dev?.dns || body.device;
      const url = servePort ? `https://${host}:${servePort}/` : '';
      app.installs ||= [];
      const entry = { device: body.device, url, managed: true, port };
      const i = app.installs.findIndex((x) => x.device === body.device);
      if (i >= 0) app.installs[i] = entry; else app.installs.push(entry);
      await writeRegistry(reg, `atlas: installed ${app.name} on ${body.device}`);
      probes.clear();
      // Hand over the connections the app needs that Atlas holds a credential for.
      const caps = new Set([...(app.requires || []), ...(app.optional || [])]);
      const want = reg.connections.filter((c) => caps.has(c.provides) && c.secret).map((c) => c.id);
      if (want.length) {
        job.lines.push('· handing over ' + want.join(', '));
        try { await handOver(body.device, { put: want }, (l) => job.lines.push('· ' + l)); }
        catch (e) { job.lines.push('✗ handing over connections failed: ' + e.message); }
      }
    });
    return send(res, 202, { job: job.id });
  }
  if (p === '/api/uninstall' && req.method === 'POST') {
    let body; try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'not JSON' }); }
    const reg = await readRegistry();
    const app = reg.apps.find((a) => a.id === body.app);
    const inst = app?.installs?.find((i) => i.device === body.device);
    if (app && (transfers.records()[folderOf(app)] || (lyraManaged && folderOf(app) === 'lyra')))
      return send(res, 409, { error: 'Use handover to change the active device' });
    if (!inst) return send(res, 404, { error: 'not installed there' });
    if (app.id === 'atlas' && body.device === (await tailscale()).devices.find((d) => d.self)?.id)
      return send(res, 400, { error: 'Atlas can’t remove itself from the device it runs on' });
    const drop = async (message) => {
      const r = await readRegistry();
      const a = r.apps.find((x) => x.id === body.app);
      a.installs = (a.installs || []).filter((i) => i.device !== body.device);
      await writeRegistry(r, message);
      probes.clear();
    };
    if (inst.local) {
      if (instance && preparedApps.delete(folderOf(app))) saveRunList();
      if (!inst.prepared && body.device === await selfDevice() && runner?.has(folderOf(app))) { await runner.remove(folderOf(app)); saveRunList(); }
      await drop(`atlas: ${app.name} taken off ${body.device}`);
      return send(res, 200, { ok: true });
    }
    if (!inst.managed) { await drop(`atlas: ${app.name} taken off ${body.device}`); return send(res, 200, { ok: true }); }
    const target = reg.deviceSsh?.[body.device];
    if (!target) return send(res, 400, { error: 'the device has no SSH target' });
    const job = startJob(`Remove ${app.name} from ${body.device}`, target, uninstallScript({ repo: app.repo, path: app.path, port: inst.port }),
      () => drop(`atlas: removed ${app.name} from ${body.device}`));
    return send(res, 202, { job: job.id });
  }
  if (req.method !== 'GET') return send(res, 405, { error: 'method' });

  if (p === '/api/health') return send(res, 200, { ok: true, ...(workspace && {instance:workspace}) });
  if (p.startsWith('/api/jobs/')) {
    const job = jobs.get(p.slice('/api/jobs/'.length));
    return job ? send(res, 200, job) : send(res, 404, { error: 'no such job' });
  }
  if (p === '/api/plan') {
    const plan = await installPlan(url.searchParams.get('app'), url.searchParams.get('device'));
    return send(res, 200, { installable: !!plan.installable, reason: plan.reason || plan.error || '', manifest: plan.manifest || null, target: plan.target || null, kind: plan.kind || 'ssh' });
  }

  if (p.startsWith('/api/icon/') && req.method === 'GET') {
    const icon = await appIcon(decodeURIComponent(p.slice('/api/icon/'.length)));
    if (!icon.body) return send(res, 404, 'none', 'text/plain');
    res.writeHead(200, { 'Content-Type': icon.type, 'Cache-Control': 'max-age=600' });
    return res.end(icon.body);
  }
  if (p.startsWith('/lib-ui/')) {
    const file = libUi.path(p.slice('/lib-ui/'.length));
    if (!file) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, await fs.readFile(file), p.endsWith('.json') ? 'application/json' : 'text/css');
  }
  const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'no', 'text/plain');
  let body;
  try { body = await fs.readFile(file); }
  catch { return send(res, 404, 'not found', 'text/plain'); }
  if (rel === 'index.html' || rel === 'manifest.webmanifest') body = await versionIcon(body);
  return send(res, 200, body, TYPES[path.extname(file)] || 'application/octet-stream');
}

const server = http.createServer((req, res) => {
  control(req, res).catch((e) => { log('error', e); if (!res.headersSent) send(res, 500, { error: String(e.message || e) }); });
});

function validHttpPeer(req,id) {
  if (req.headers.origin || !httpPeers().includes(id)) return false;
  const actual = Buffer.from(req.headers.authorization || '');
  const wanted = Buffer.from('Bearer ' + peerToken(configuredPeers[id]));
  return actual.length === wanted.length && timingSafeEqual(actual,wanted);
}
function relayAllowed(app,id) {
  if (!supervised(app)) return false;
  const record = transfers.records()[app];
  return record
    ? record.phase === 'here' && record.from === id || record.phase === 'checking' && record.to === id
    : autoPaired(id) || directorPeers.includes(id) || app === 'lyra' && lyra?.mayRun();
}

// The Hub accepts peer requests before the runner and its children are ready.
// Wait only for startup, without replaying a request or launching a second
// worker. Recheck authorization and the transfer fence after each wait.
async function relayTarget(app,id,connection) {
  const deadline = Date.now() + 15000;
  for (;;) {
    if (!relayAllowed(app,id)) return {status:403,error:'No active handover for this peer'};
    const state = runnerReady && runner.transfer.inspect(app);
    if (!runner || shuttingDown || connection.destroyed || Date.now() >= deadline)
      return {status:503,error:'Atlas on ' + directorDevice + ' is not ready to serve ' + app + '. Retry shortly.'};
    if (!state || state.starting && !state.fenced) {
      await new Promise(resolve => setTimeout(resolve,100));
      continue;
    }
    const worker = runner.list().find(row => row.name === app);
    if (isLocalWorker(app,state) && worker?.port) return {port:worker.port};
    // Only return known service diagnostics. Child errors can contain private paths.
    const conflict = /^Disable the independent Lyra unit [a-z.-]+ before preparing this peer$/.test(worker?.error);
    const reason = state.reason || (state.fenced || !transfers.permitsRun(app) ? 'handover in progress' :
      conflict ? worker.error : worker?.state || 'not installed in the runner');
    return {status:503,error:app + ' is unavailable on ' + directorDevice + ' (' + reason + '). Check the app in Atlas on that device.'};
  }
}
const workerSockets = new Map();
server.on('upgrade',(req,socket,head) => {
  const id = req.headers['x-atlas-device'];
  const app = req.headers['x-atlas-service'];
  const route = contractFor(app)?.browserSocket;
  if (!route || req.url !== '/api/handovers/peer/relay' || !validHttpPeer(req,id)) return socket.destroy();
  socket.on('error',() => socket.destroy());
  relayTarget(app,id,socket).then(({port}) => {
    if (!port || socket.destroyed) return socket.destroy();
    workerSockets.set(socket,app);
    socket.once('close',() => workerSockets.delete(socket));
    const url = new URL(route,localUrl(port));
    bridgeSocket(req,socket,head,url,{Origin:url.origin,Forwarded:'for=unknown'});
  }).catch(() => socket.destroy());
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { log(`port ${PORT} in use: Atlas is already running`); process.exit(0); }
  throw e;
});
// A shutdown or logoff (SIGHUP on Windows), Ctrl+C or a stop from systemd: the data goes to GitHub first.
if (instance && process.send) {
  process.on('message', msg => { if (msg === 'shutdown') shutdown(); });
  process.on('disconnect', () => shutdown());
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, () => shutdown(0, sig));

if (active()) await store.init().catch((e) => log('data-atlas:', e.message));
if (ownerLedger && active()) {
  if (director.status().epoch === 0 && !existsSync(path.join(home.folderFor('atlas'),'app-owners.json')))
    ownerLedger.initialize(initialAppOwners(await readRegistry(),transfers.records(),CONFIG.director?.appOwners));
  else ownerLedger.snapshot();
}
for (const [id, target] of Object.entries(instance ? {} : (await store.read().catch(() => ({}))).deviceSsh || {})) {
  if (/^[a-z0-9][a-z0-9-]*$/.test(id) && typeof target === 'string' && /^[a-z0-9][a-z0-9.@_-]*$/i.test(target)) sshPeers.set(id, target);
}
await secrets.init().then((st) => log(st.available ? 'credentials: on' : 'credentials: off, ' + st.reason));
if (store.status.mode === 'git') setInterval(() => scheduleShared(() => store.pull().then(() => probes.clear())), 5 * 60_000).unref();

// The apps start once Atlas has its port, so a second Atlas never starts them twice.
async function startRunner() {
  if (echo && active() && echo.status.sha !== await echoRevision(echoCache).catch(() => null)) echo.changed();
  if (homeReady) {
    // The first tick right away: after a night off it makes the day commit for the day before.
    scheduleShared(() => home.tick());
    setInterval(() => scheduleShared(() => home.tick()), 15 * 60_000).unref();
  }
  if (!runner) { echo?.start(); return; }
  if (home && !homeReady && !lyra) { log('run: no apps started, the data home is not ready:', home.status.error); return; }
  if (active() || directorPeers.length) {
    await model.sync().catch(() => log('Workspace AI unavailable, retaining last selection'));
    setInterval(() => { if (!active()) model.sync().catch(() => {}); }, 30000).unref();
  }
  await runner.init(name => !home || homeReady || name === 'lyra');
  runnerReady = true;
  currentRuntime = app => {
    const row = transfers.records()[app];
    return row?.phase === 'here' && row.to === directorDevice && ownerLedger?.snapshot().owners[app] === directorDevice;
  };
  if (appIntegration) directorOwners = await appIntegration.readOwners().catch(() => ({}));
  await refreshProxies();
  setInterval(refreshProxies, 1000).unref();
  syncHestiaGoogle();
  setInterval(syncHestiaGoogle, 60000).unref();
  const here = await localDevice();
  for (const record of Object.values(transfers.records())) {
    if (record.from === here && ['checking', 'stopping', 'publishing', 'sending'].includes(record.phase)) {
      // A paired Hub can pick up the release a deploy cycle after its
      // sender. Replay only this exact saved request and only on that error.
      const resume = async remaining => {
        if (shuttingDown) return;
        try { await moveApp(record.app, record.to, record.id); }
        catch (error) {
          log('handover:',record.app,error.message);
          if (remaining && autoPaired(record.to) && /tailscale serve status.*retry setup/i.test(error.message))
            setTimeout(() => resume(remaining - 1),60000).unref();
        }
      };
      resume(6);
    }
  }
  await recordLocalInstalls().catch(e => log('installs:',e.message));
  // Wait for the owner's listener before using the first Echo slot.
  if (instance && runner.has('hestia')) {
    for (let i = 0; i < 50 && !shuttingDown && !await runner.health('hestia'); i++)
      await new Promise(resolve => setTimeout(resolve,200));
  }
  if (!shuttingDown) echo?.start();
  setInterval(() => {
    scheduleShared(() => runner.runTimers(name => name !== 'lyra' || !lyraManaged));
    if (lyra?.mayRun() && transfers.permitsRun('lyra'))
      runner.runTimers(name => name === 'lyra').catch(error => log('Lyra timer:', error.message));
  }, 60_000).unref();
  {
    let last = Date.now();
    const publish = () => {
      if (!lyra?.mayRun() || !transfers.permitsRun('lyra')) return;
      last = Date.now();
      transfers.localWrite('lyra', () => lyra.tick()).catch(error => log('Lyra checkpoint:', error.message));
    };
    if (lyra?.status().pending) publish();
    setInterval(() => {
      if (lyra?.status().pending || Date.now() - last >= 15 * 60_000) publish();
    }, 60_000).unref();
  }
  // Each deploy check is followed by the desktop apps' (Odysseus): rebuilt when their folder changed.
  const deployAll = () => runner.deploy().catch((e) => log('deploy:', e.message))
    .then(() => updateDesktopApps()).catch((e) => log('desktop:', e.message));
  setInterval(deployAll, 10 * 60_000).unref();
  setTimeout(deployAll, 60_000).unref();
}

const refreshRoutes = cached(60000,async () => {
  const network = await tailscale(true);
  const online = new Set(network.devices.filter(d => network.running && d.online && !d.self).map(d => d.id));
  for (const id of Object.keys(visibleHubs)) if (!online.has(id)) delete visibleHubs[id];
  const registry = await store.read().catch(() => ({}));
  const installs = registry.apps?.filter(app => folderOf(app) === 'atlas').flatMap(app => app.installs || []) || [];
  if (!instance) await Promise.all(network.devices.filter(d => online.has(d.id) && !autoPaired(d.id)).map(async d => {
    const candidates = [configuredPeers[d.id]?.url,peerServices[d.id]?.atlas,
      ...installs.filter(i => i.device === d.id).map(i => i.url)].filter(Boolean);
    visibleHubs[d.id] = await locateHub(d,candidates);
  }));
  await Promise.allSettled(peerIds().map(async id => {
    if (online.has(id)) await discoverPeerRoutes(id);
    else forgetRoutes(id,'Peer offline');
  }));
  return true;
});
server.listen(PORT, '127.0.0.1', () => {
  refreshRoutes().catch(() => {});
  setInterval(() => refreshRoutes().catch(() => {}),60000).unref();
  const credentialFile = path.join(DATA,'handover-loopback.json');
  const stagedCredential = credentialFile+'.'+randomUUID();
  writeFileSync(stagedCredential, JSON.stringify({port:server.address().port, token:loopbackToken}), {flag:'wx',mode:0o600,flush:true});
  renameSync(stagedCredential,credentialFile);
  if (process.send) process.send({ listening: server.address().port });
  log(`Atlas on http://127.0.0.1:${PORT}/ · data in ${DATA} · state ${store.status.mode === 'home' ? 'in the data home (' + HOME_REPO + ')' : store.status.mode === 'git' ? 'in ' + DATA_REPO : 'local only'}${runner ? ' · runs ' + RUN.join(', ') : ''}`);
  // A pre-start sweep sees closed ports and the old install locations.
  // Wait for ownership, workers and local relay listeners before probing.
  startRunner().catch((e) => log('run:', e.message)).then(() => {
    probes.clear();
  });
  if (!instance) libUi.afterBoot(); // after start, never before: loading stays as fast as it is
});
