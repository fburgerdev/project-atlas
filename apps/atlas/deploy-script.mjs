import { supportsTransferData } from './transfer-contracts.mjs';
// Pure builders for what Atlas runs on a Linux device over SSH: the install script, the systemd unit,
// the uninstall script. No I/O here, so the tests can check them.
//
// An app is installable when its repo carries an atlas.json:
// {
//   "name": "Atlas",
//   "port": 4710,                 // the port it listens on, on 127.0.0.1
//   "health": "/",                // a path that answers 2xx/3xx when the app is up
//   "serve": true,                // publish it on the tailnet over HTTPS (tailscale serve); default true
//   "env": { "ATLAS_PORT": "{port}" },   // extra environment; {port} is replaced
//   "linux": { "install": ["npm ci --omit=dev"], "start": "node server.mjs" }
// }
// Atlas always sets PORT and HOST=127.0.0.1 as well.

export const MARK = '# Managed by Atlas.';

// Only Atlas itself has a multi-device service recipe. Other apps can be
// staged through a paired runner, which never invokes their start command.
export function atlasServiceRecipe(repo, dir) {
  return ['fburgerdev/project-atlas','meet-project-atlas/project-atlas'].includes(repo) && dir === 'apps/atlas';
}

export async function stageRunnerInstall(name, { runner, manifest, lyra }) {
  if (!runner || !manifest?.local?.start || !Number.isInteger(manifest.port))
    throw new Error('This app has no supported standby recipe');
  if (name === 'lyra') {
    const peer = lyra();
    if (!peer.status().prepared) await peer.prepare();
  } else if (manifest.transfer && supportsTransferData(name)) {
    await runner.transfer.prepare(name);
  } else if (!runner.has(name) && !await runner.installDependencies(name)) {
    throw new Error('Target app dependencies are unavailable');
  }
  return { prepared: true, port: manifest.port };
}

const NAME = /^[A-Za-z0-9._-]+$/;
const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
// The app's folder in its repo, when the repo holds several apps (project-atlas: apps/<name>).
const DIR = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE = (s) => typeof s === 'string' && !/['\n\r]/.test(s);

export function validManifest(m) {
  if (!m || typeof m !== 'object') return 'atlas.json is not an object';
  if (!Number.isInteger(m.port) || m.port < 1024 || m.port > 65535) return 'atlas.json needs a port between 1024 and 65535';
  if (m.health !== undefined && !(SAFE(m.health) && m.health.startsWith('/'))) return 'health must be a path starting with /';
  if (!m.linux || !SAFE(m.linux.start) || !m.linux.start.trim()) return 'atlas.json needs linux.start';
  if (m.linux.install !== undefined && !(Array.isArray(m.linux.install) && m.linux.install.every(SAFE))) return 'linux.install must be a list of commands';
  if (m.env !== undefined && !(typeof m.env === 'object' && Object.entries(m.env).every(([k, v]) => ENV_KEY.test(k) && SAFE(String(v))))) return 'env must map names to values';
  return null;
}

// The service is named after the repo, or for an app in a folder after the folder: apps/chronos → app-chronos.
export const serviceName = (repo, dir = '') => (dir ? `app-${dir.split('/').pop()}` : repo.split('/')[1]);

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

const lyraServiceGuard = name => name === 'app-lyra' || name === 'app-music-ai'
  ? `atlas_data="\${ATLAS_DATA:-$HOME/.local/share/atlas}"
if [ -e "$atlas_data/peer-paired" ] || [ -e "$atlas_data/director-paired" ]; then fail "Manage Lyra through the local Atlas peer"; fi`
  : '';

export function unitFile({ name, manifest, port, about = '', workdir = name }) {
  const env = { PORT: port, HOST: '127.0.0.1', ...Object.fromEntries(Object.entries(manifest.env || {}).map(([k, v]) => [k, String(v).replaceAll('{port}', port)])) };
  return [
    `${MARK} Changes here are overwritten on the next install from Atlas.`,
    '[Unit]',
    `Description=${(about || manifest.name || name).replace(/\n/g, ' ')} (${name}, installed by Atlas)`,
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    `WorkingDirectory=%h/${workdir}`,
    ...Object.entries(env).map(([k, v]) => `Environment=${k}=${v}`),
    `ExecStart=/bin/bash -lc 'exec ${manifest.linux.start}'`,
    'Restart=on-failure',
    'RestartSec=5',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

// Lines starting with "ATLAS:" are read by the server: STEP (progress), DONE <port> <servePort|-> (success), FAIL <why>.
export function installScript({ repo, path: dir = '', manifest, port, about }) {
  if (!REPO.test(repo)) throw new Error('bad repo name');
  if (dir && !DIR.test(dir)) throw new Error('bad app folder');
  if (!atlasServiceRecipe(repo, dir)) throw new Error('Singleton apps require a standby recipe on a paired Atlas');
  const name = serviceName(repo, dir);
  const clone = repo.split('/')[1];
  const workdir = dir ? `${clone}/${dir}` : clone;
  if (!NAME.test(name)) throw new Error('bad app name');
  const health = manifest.health || '/';
  const serve = manifest.serve !== false;
  const steps = (manifest.linux.install || []).map((cmd) =>
    `say ${q('running: ' + cmd)}\nbash -lc ${q(cmd)} || fail ${q('install step failed: ' + cmd)}`).join('\n');
  return `set -u
say() { echo "ATLAS:STEP $*"; }
fail() { echo "ATLAS:FAIL $*"; exit 1; }
name=${q(name)}
dir="$HOME/"${q(clone)}
app="$HOME/"${q(workdir)}
unit="$HOME/.config/systemd/user/$name.service"
port=${port}
${lyraServiceGuard(name)}

if [ -f "$unit" ] && ! grep -qF ${q(MARK)} "$unit"; then fail "$name already runs on this device outside Atlas; Atlas leaves it alone"; fi
if [ ! -f "$unit" ] && ss -ltnH "sport = :$port" | grep -q .; then fail "port $port is already in use on this device"; fi

if [ -d "$dir/.git" ]; then
  say "updating $dir"
  git -C "$dir" pull --ff-only -q || fail "could not update $dir"
elif [ -e "$dir" ]; then
  fail "$dir exists and is not a clone of ${repo}"
else
  say "cloning ${repo}"
  gh repo clone ${q(repo)} "$dir" -- -q || git clone -q ${q('https://github.com/' + repo)} "$dir" || fail "could not clone ${repo}"
fi
cd "$app" || fail "no $app"
${steps}

say "writing the service $name.service"
mkdir -p "$HOME/.config/systemd/user"
cat > "$unit" <<'ATLAS_UNIT'
${unitFile({ name, manifest, port, about, workdir })}ATLAS_UNIT
systemctl --user daemon-reload
systemctl --user enable -q "$name.service"
systemctl --user restart "$name.service" || fail "the service did not start"

say "waiting for it to answer on 127.0.0.1:$port"
up=""
for i in $(seq 1 30); do
  if curl -fsS -o /dev/null --max-time 3 "http://127.0.0.1:$port${health}" 2>/dev/null; then up=1; break; fi
  sleep 2
done
if [ -z "$up" ]; then
  journalctl --user -u "$name.service" -n 15 --no-pager 2>/dev/null | sed 's/^/  /'
  fail "it did not answer within a minute"
fi

serve_port="-"
${serve ? `say "publishing it on the tailnet"
used=" $(sudo -n tailscale serve status 2>/dev/null | grep -o 'ts\\.net:[0-9]*' | cut -d: -f2 | tr '\\n' ' ') "
mine=$(sudo -n tailscale serve status 2>/dev/null | grep -B1 "127.0.0.1:$port\\$" | grep -o 'ts\\.net:[0-9]*' | cut -d: -f2 | head -1)
if [ -n "$mine" ]; then serve_port="$mine"; else
  for p in 12443 13443 14443 15443 16443 17443 18443 19443; do
    case "$used" in *" $p "*) ;; *) serve_port=$p; break;; esac
  done
  [ "$serve_port" = "-" ] && fail "no free HTTPS port for tailscale serve"
  sudo -n tailscale serve --bg --https="$serve_port" "http://127.0.0.1:$port" >/dev/null || fail "tailscale serve failed (needs passwordless sudo)"
fi` : ''}
echo "ATLAS:DONE $port $serve_port"
`;
}

export function uninstallScript({ repo, path: dir = '', port }) {
  const name = serviceName(repo, dir);
  if (!NAME.test(name)) throw new Error('bad app name');
  return `set -u
say() { echo "ATLAS:STEP $*"; }
fail() { echo "ATLAS:FAIL $*"; exit 1; }
name=${q(name)}
unit="$HOME/.config/systemd/user/$name.service"
port=${Number(port) || 0}
${lyraServiceGuard(name)}
if [ -f "$unit" ] && ! grep -qF ${q(MARK)} "$unit"; then fail "$name was not installed by Atlas; Atlas leaves it alone"; fi
if [ -f "$unit" ]; then
  say "stopping $name.service"
  systemctl --user disable --now -q "$name.service" 2>/dev/null
  rm -f "$unit"
  systemctl --user daemon-reload
fi
if [ "$port" -gt 0 ]; then
  sp=$(sudo -n tailscale serve status 2>/dev/null | grep -B1 "127.0.0.1:$port\\$" | grep -o 'ts\\.net:[0-9]*' | cut -d: -f2 | head -1)
  if [ -n "$sp" ]; then say "taking it off the tailnet"; sudo -n tailscale serve --https="$sp" off >/dev/null 2>&1; fi
fi
say "the files in ~/$name stay"
echo "ATLAS:DONE $port -"
`;
}

// Reads the marker lines of a script's output.
export function parseLine(line) {
  const m = /^ATLAS:(STEP|DONE|FAIL) ?(.*)$/.exec(line.trim());
  if (!m) return { kind: 'out', text: line };
  if (m[1] === 'DONE') {
    const [port, sp] = m[2].split(/\s+/);
    return { kind: 'done', port: Number(port), servePort: sp && sp !== '-' ? Number(sp) : null };
  }
  return { kind: m[1].toLowerCase(), text: m[2] };
}
