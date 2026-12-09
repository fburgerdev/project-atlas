import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const windows = process.platform === 'win32';

// Resolve existing ancestors too, so junctions and symlinks cannot redirect a local
// credential directory into the app's checkpointed data home.
function physicalPath(dir) {
  if (existsSync(dir)) return realpathSync.native(dir);
  if (dir === path.dirname(dir)) throw new Error('Local Outlook storage volume unavailable.');
  return path.join(physicalPath(path.dirname(dir)), path.basename(dir));
}

function dpapi(bytes, operation) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$outputBytes = [Security.Cryptography.ProtectedData]::' + operation +
      '($inputBytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Write([Convert]::ToBase64String($outputBytes))',
  ].join('\n');
  const exe = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: bytes.toString('base64'), windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  if (result.status !== 0 || !result.stdout?.length) throw new Error('Windows could not access the current user’s Outlook credentials.');
  return Buffer.from(result.stdout.toString('ascii'), 'base64');
}

export function outlookCredentials(dataDir, override = process.env.HERMES_OUTLOOK_CREDENTIAL_DIR) {
  const data = physicalPath(path.resolve(dataDir));
  const instance = createHash('sha256').update(windows ? data.toLowerCase() : data).digest('hex');
  const config = windows ? (process.env.LOCALAPPDATA || path.join(homedir(), 'AppData/Local')) :
    (process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'));
  const folder = physicalPath(path.resolve(override || path.join(config, 'atlas', 'hermes-outlook'), instance));
  // Atlas passes <checkpoint repo>/apps/hermes; also protect standalone Hermes data.
  const dataRoot = path.basename(path.dirname(data)).toLowerCase() === 'apps' ? path.dirname(path.dirname(data)) : data;
  const relative = path.relative(dataRoot, folder);
  if (!relative || !(relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative))) {
    throw new Error('The local Outlook credential directory must be outside the Atlas data home.');
  }
  const file = path.join(folder, windows ? 'outlook.dpapi' : 'outlook.json');
  return {
    load() {
      let bytes;
      try { bytes = readFileSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error('Cannot read local Outlook credentials.'); }
      try { return JSON.parse((windows ? dpapi(bytes, 'Unprotect') : bytes).toString('utf8')); }
      catch { throw new Error('Cannot unlock local Outlook credentials for this OS user.'); }
    },
    save(record) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      if (!windows) chmodSync(folder, 0o700);
      const bytes = Buffer.from(JSON.stringify(record));
      const tmp = file + '.' + randomUUID() + '.tmp';
      try {
        writeFileSync(tmp, windows ? dpapi(bytes, 'Protect') : bytes, { mode: 0o600, flag: 'wx' });
        renameSync(tmp, file);
      } finally { rmSync(tmp, { force: true }); }
    },
    clear() { rmSync(file, { force: true }); },
  };
}
