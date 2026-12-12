// Starts apps straight from this repo, next to the live ones, without touching them.
//
//   node scripts/dev.mjs                  hestia, atlas, hermes and chronos
//   node scripts/dev.mjs hestia hermes    only those
//   node scripts/dev.mjs --list           what each app gets, nothing started
//
// Every app runs on its live port + 1000, with its data in .dev-data/<app>/ (git ignores it),
// and nothing it does goes back to GitHub or to the live apps' data:
//   hestia    stand-in Claude and a throwaway vault, no self-update, no data repo
//   atlas     local registry, seeded once from a copy of the live one; credentials it hands
//             out go to .dev-data/atlas/connections, not to the live folder
//   hermes    no Gmail sync (HERMES_NO_SYNC); --sync turns it on, reading Gmail with the
//             live connections and sorting into its own data
//   chronos   own data; reads the live brain's Projects Index
//   mnemo     reads the live brain, never writes it
//   lyra      own data, no timers (the morning playlist stays the Pi's)
//   odysseus  own profile, no sync to app-browser-data (opens a window)
// The live brain is only read. By default Hestia's clone of fburgerdev/brain; --brain=mnemo (or
// DEV_BRAIN=mnemo) reads apps/mnemo in the live Atlas's data-project-atlas clone, --brain=<folder>
// any folder, e.g. apps/mnemo in a clone of data-project-atlas of your own.
// --fresh deletes an app's .dev-data folder before it starts. Ctrl+C stops all of them.
// Each app's output goes to the console, prefixed, and to .dev-data/<app>/dev.log.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { assertPortFree } from '../apps/atlas/transfer-lifecycle.mjs';

const root = path.resolve(import.meta.dirname, '..');
const devData = path.join(root, '.dev-data');
const win = process.platform === 'win32';
const localData = win ? (process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')) : (process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'));
const liveAtlas = path.join(localData, 'atlas');
const brainArg = (process.argv.find((a) => a.startsWith('--brain=')) || '').slice(8) || process.env.DEV_BRAIN || '';
const liveBrain = !brainArg ? path.join(localData, 'app-ai', 'brain') // the live Hestia's clone of the vault, only read
  : brainArg.toLowerCase() === 'mnemo' ? path.join(liveAtlas, 'data-project-atlas', 'apps', 'mnemo')
    : path.resolve(brainArg);

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=dev', '-c', 'user.email=dev@localhost', ...args], { cwd, stdio: 'ignore' });

// A throwaway vault for the stand-in Hestia, made once (like apps/hestia/scripts/demo.mjs).
function demoVault(dir) {
  const remote = path.join(dir, 'vault.git');
  if (fs.existsSync(remote)) return remote;
  const seed = path.join(dir, 'vault-seed');
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '--bare', '-b', 'main', remote);
  git(dir, 'clone', remote, seed);
  const files = {
    'CLAUDE.md': '# Dev vault\n',
    'AGENTS.md': '# Dev vault\n',
    'Agent/Instructions.md': '# Instructions\n',
    'Agent/Thinking With Me.md': '# Thinking With Me\n',
    'Agent/Reply Format.md': '# Reply Format\n',
    'Core/Next Actions.md': '# Next Actions\n\n- [ ] Try project-atlas\n',
    'Core/Areas/Project Atlas.md': '# Project Atlas\n\ngoal: all apps in one repo\n',
    'Core/Projects/Projects Index.md': '# Projects Index\n\n## [[Project Atlas]]\n\n—\n',
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(seed, rel)), { recursive: true });
    fs.writeFileSync(path.join(seed, rel), text);
  }
  git(seed, 'checkout', '-B', 'main');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-m', 'dev vault');
  git(seed, 'push', 'origin', 'main');
  fs.rmSync(seed, { recursive: true, force: true });
  return remote;
}

// Ktesios deliberately refuses storage inside Git.
const privateDev = path.join(localData,'atlas-dev',createHash('sha256').update(root).digest('hex').slice(0,20));
const devFolder = name => name === 'ktesios' ? path.join(privateDev,name) : path.join(devData,name);
const sync = process.argv.includes('--sync');

const APPS = {
  ktesios: {
    port: 5780, cmd: ['server.mjs'],
    env: data => ({ PORT:'5780', KTESIOS_DATA:data, KTESIOS_INTERVAL_MINUTES:'0' }),
    health: '/api/health',
  },
  talos: {
    port: 5790, cmd: ['server.mjs'],
    env: data => ({ TALOS_DATA:data, TALOS_PORT: '5790', TALOS_HESTIA_URL: 'http://127.0.0.1:5317' }), health: '/api/health',
  },
  agora: {
    port: 5770,
    cmd: ['server.mjs'],
    env: data => ({ PORT:'5770', AGORA_DATA:data, AGORA_BRAIN:liveBrain }),
    health: '/api/health',
  },
  athena: {
    port: 5760,
    cmd: ['server.mjs'],
    env: data => ({ PORT:'5760', ATHENA_DATA:data, ATHENA_INTERVAL_MINUTES:'0' }),
    health: '/api/health',
  },
  deadalus: {
    port: 5750,
    cmd: ['server.mjs'],
    env: data => ({ PORT:'5750', ATLAS_APP_DATA:data, DAEDALUS_BRAIN:liveBrain, DEADALUS_INTERVAL_MINUTES:'0' }),
    health: '/api/health',
  },
  hestia: {
    port: 5317,
    cmd: ['server/index.js'],
    env: (data) => ({ APP_AI_FAKE: '1', APP_AI_DATA: path.join(data, 'data'), APP_AI_BRAIN_REPO: demoVault(data), APP_AI_DATA_REPO: '', APP_AI_PORT: '5317' }),
    health: '/api/health',
  },
  atlas: {
    port: 5700,
    cmd: ['server.mjs'],
    env: (data) => {
      const reg = path.join(data, 'registry.json');
      const live = path.join(liveAtlas, 'data-atlas', 'registry.json');
      if (!fs.existsSync(reg)) {
        const template = fs.existsSync(live) ? live : path.join(root,'apps','atlas','seed','registry.json');
        const registry = JSON.parse(fs.readFileSync(template,'utf8'));
        registry.deviceSsh = {};
        for (const app of registry.apps) app.installs = [];
        fs.writeFileSync(reg,JSON.stringify(registry,null,2));
      }
      return { ATLAS_PORT: '5700', ATLAS_DATA: data, ATLAS_DATA_REPO: '', ATLAS_CONNECTIONS_DIR: path.join(data, 'connections') };
    },
    health: '/api/health',
  },
  hermes: {
    port: 5950,
    cmd: ['server.mjs'],
    env: (data) => ({ PORT: '5950', HERMES_PORT: '5950', HERMES_DATA: data, HERMES_BRAIN: liveBrain, ...(sync ? { HERMES_EVERY_MIN: '30' } : { HERMES_NO_SYNC: '1' }) }),
    health: '/api/health',
  },
  chronos: {
    port: 5720,
    cmd: ['server.mjs'],
    env: (data) => ({ PORT: '5720', CHRONOS_DATA: data, CHRONOS_BRAIN:liveBrain, CHRONOS_PROJECTS_INDEX: path.join(liveBrain, 'Core', 'Projects', 'Projects Index.md') }),
    health: '/api/health',
  },
  mnemo: {
    port: 5730,
    cmd: ['server.mjs'],
    env: data => ({ PORT: '5730', MNEMO_DATA:data, MNEMO_VAULT: liveBrain }),
    health: '/api/health',
  },
  dio: {
    port: 5740,
    cmd: ['server.mjs'],
    env: () => ({ PORT: '5740' }),
    health: '/',
  },
  lyra: {
    port: 5800,
    cmd: ['server/index.js'],
    env: (data) => ({ PORT: '5800', MUSIC_DATA: data, MUSIC_PUBLIC_URL:'http://127.0.0.1:5800' }),
    health: '/',
  },
  odysseus: {
    port: null,
    cmd: ['node_modules/electron/cli.js', '.'],
    env: (data) => ({ APP_BROWSER_DATA: data }),
  },
};
const DEFAULT = ['hestia', 'atlas', 'hermes', 'chronos'];

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const unknown = args.filter((a) => !Object.hasOwn(APPS,a));
if (unknown.length) { console.error(`Unknown app: ${unknown.join(', ')}. Apps: ${Object.keys(APPS).join(', ')}`); process.exit(1); }
const chosen = [...new Set(args.length ? args : DEFAULT)];

if (process.argv.includes('--list')) {
  for (const name of Object.keys(APPS)) console.log(`${name.padEnd(9)} ${APPS[name].port ? 'http://127.0.0.1:' + APPS[name].port + '/' : '(window)'}  data ${devFolder(name)}`);
  console.log(`brain     ${liveBrain}${fs.existsSync(path.join(liveBrain, 'Core')) ? '' : '  (not found)'}`);
  process.exit(0);
}

// Dependencies, once per app folder (and again with --install).
function install(cwd) {
  const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  const needs = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length > 0;
  if (!needs || (fs.existsSync(path.join(cwd, 'node_modules')) && !process.argv.includes('--install'))) return true;
  const lock = fs.existsSync(path.join(cwd, 'package-lock.json'));
  console.log(`[dev] ${path.basename(cwd)}: npm ${lock ? 'ci' : 'install'} …`);
  const r = spawnSync('npm', [lock ? 'ci' : 'install', '--no-audit', '--no-fund'], { cwd, stdio: 'inherit', shell: true });
  return r.status === 0;
}

const devAtlas = path.join(devData,'atlas');
const common = {...process.env};
for (const key of Object.keys(common))
  if (/^(ATLAS|APP_AI|ATHENA|MNEMO|CHRONOS|HERMES|HESTIA|TALOS|KTESIOS|MUSIC|AGORA|DAEDALUS)_/i.test(key)) delete common[key];
for (const [name,app] of Object.entries(APPS))
  if (app.port) common[name.toUpperCase() + '_URL'] = 'http://127.0.0.1:' + app.port;
Object.assign(common,{
  ATLAS_PRIVATE_DIR:devAtlas, APP_BROWSER_ATLAS:'',
  ATLAS_DATA:devAtlas, ATLAS_PORT:'5700', ATLAS_DATA_HOME:'', ATLAS_RUN:'',
  ATLAS_GMAIL_ACCESS_DIR:path.join(devAtlas,'gmail-access'),
  ATLAS_CONNECTIONS_DIR:path.join(devAtlas,'connections'),
  ATLAS_AGE_IDENTITY:path.join(devAtlas,'age.key'),
  CHRONOS_KEY_FILE:path.join(devAtlas,'chronos.key'),
  HESTIA_PRIVATE_UPLOADS:path.join(devData,'hestia','private'),
  HERMES_OUTLOOK_CREDENTIAL_DIR:path.join(devAtlas,'outlook'),
});
for (const name of chosen) {
  const {port} = APPS[name];
  if (port) await assertPortFree(port).catch(()=>{throw Error(name+' dev port '+port+' is occupied')});
}
const children = [];
let stopping = false;
function stopAll() {
  if (stopping) return;
  stopping = true;
  for (const c of children) { try { c.kill(); } catch { /* gone */ } }
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);

for (const name of chosen) {
  const app = APPS[name];
  const cwd = path.join(root, 'apps', name);
  const data = devFolder(name);
  if (process.argv.includes('--fresh')) fs.rmSync(data, { recursive: true, force: true });
  fs.mkdirSync(data, { recursive: true });
  if (!install(cwd)) { console.error(`[dev] ${name}: installing failed, not started`); continue; }
  const logFile = fs.createWriteStream(path.join(data, 'dev.log'), { flags: 'a' });
  logFile.write(`\n=== ${new Date().toISOString()} start\n`);
  const child = spawn(process.execPath, app.cmd, { cwd, env: { ...common, ...app.env(data),
    ...(name === 'hermes' && sync && {ATLAS_CONNECTIONS_DIR:process.env.ATLAS_CONNECTIONS_DIR || path.join(os.homedir(),'.config','atlas','connections')}) }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const tag = `[${name}]`.padEnd(11);
  for (const stream of [child.stdout, child.stderr]) {
    let rest = '';
    stream.on('data', (buf) => {
      logFile.write(buf);
      const lines = (rest + buf.toString()).split(/\r?\n/);
      rest = lines.pop();
      for (const line of lines) console.log(tag + line);
    });
  }
  child.on('exit', (code) => { console.log(`${tag}stopped (code ${code})`); logFile.end(); });
}

// Says once which apps answer, so a start that went wrong shows at once.
setTimeout(async () => {
  for (const name of chosen) {
    const app = APPS[name];
    if (!app.port) continue;
    const url = `http://127.0.0.1:${app.port}/`;
    const ok = await fetch(url + (app.health || '').replace(/^\//, ''), { signal: AbortSignal.timeout(4000) }).then((r) => r.ok, () => false);
    console.log(`[dev] ${name.padEnd(8)} ${url}  ${ok ? 'answers' : 'does not answer yet (see .dev-data/' + name + '/dev.log)'}`);
  }
}, 8000);
