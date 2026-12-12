import fs from 'node:fs/promises';
import path from 'node:path';

// Verify the service manager's PID against the running process, not merely a
// service name or an HTTP response from whatever happens to own port 4800.
export async function inspectStandaloneLyra({ run, appDirs, dataDirs, inspectLibrary,
  readFile = fs.readFile, realpath = fs.realpath, platform = process.platform }) {
  if (platform !== 'linux') return null;
  const found = [];
  for (const unit of ['app-music-ai.service', 'app-lyra.service']) {
    const result = await run('systemctl', ['--user', 'show', unit, '--property=LoadState,ActiveState,MainPID']);
    const fields = Object.fromEntries(result.out.trim().split(/\r?\n/).map(line => line.split('=')));
    if (fields.LoadState === 'not-found') continue;
    if (!result.ok || fields.LoadState !== 'loaded') throw new Error('Cannot inspect ' + unit);
    if (['inactive','failed'].includes(fields.ActiveState)) continue;
    if (fields.ActiveState !== 'active' || !/^[1-9]\d*$/.test(fields.MainPID)) throw new Error('Unstable Lyra service');
    const proc = '/proc/' + fields.MainPID;
    const [cwd, exe, args, environment] = await Promise.all([realpath(proc + '/cwd'), realpath(proc + '/exe'),
      readFile(proc + '/cmdline', 'utf8'), readFile(proc + '/environ', 'utf8')]);
    const argv = args.split('\0').filter(Boolean);
    const dir = environment.split('\0').find(entry => entry.startsWith('MUSIC_DATA='))?.slice(11);
    if (!appDirs.includes(cwd) || path.basename(exe) !== 'node' || argv.length !== 2 ||
        path.resolve(cwd, argv[1]) !== path.join(cwd, 'server/index.js') || !dataDirs.includes(dir))
      throw new Error('Unverified standalone Lyra process');
    const library = await inspectLibrary(dir);
    if (!library.snapshot || !library.login) throw new Error('Standalone Lyra requires a library and Spotify login');
    found.push({ unit, snapshot: library.snapshot });
  }
  if (found.length > 1) throw new Error('Multiple standalone Lyra processes');
  return found[0] || null;
}

export function lyraAdoptionDecision(peers, choice) {
  if (peers.length !== 2 || new Set(peers.map(p => p.device)).size !== 2 || peers.some(p => !p.device || !p.verified))
    throw new Error('Both verified Lyra devices are required');
  const candidates = peers.filter(p => p.snapshot);
  if (!candidates.length) throw new Error('No verified Lyra library');
  const owners = [...new Set(peers.map(p => p.owner).filter(Boolean))];
  if (owners.length > 1) throw new Error('Lyra ownership records disagree');
  if (peers.every(p => p.prepared)) {
    const active = candidates.find(row => row.device === owners[0]);
    if (!active) throw new Error('Cannot verify current Lyra owner');
    return {owner:active.device, snapshot:active.snapshot};
  }
  if (!owners.length && !candidates.some(p => p.standalone)) throw new Error('No verified running standalone Lyra');
  const distinct = new Set(candidates.map(p => p.snapshot));
  if (distinct.size > 1 && !choice) return { choices: candidates.map(({ device, snapshot }) => ({ device, snapshot })) };
  const selected = choice ? candidates.find(p => p.device === choice.device && p.snapshot === choice.snapshot)
    : candidates.find(p => p.device === owners[0]) || candidates.find(p => p.standalone) || candidates[0];
  if (!selected || (owners.length && owners[0] !== selected.device)) throw new Error('Selected Lyra authority changed');
  return { owner: selected.device, snapshot: selected.snapshot };
}

// Both peers must finish inspection before either receives an adoption
// command. Only the owner starts a worker; both reconcile their bookmark.
export async function adoptLyraPair({ devices, inspect, prepare, reconcile, choice }) {
  const peers = await Promise.all(devices.map(async id => {
    const row = await inspect(id);
    if (row.device !== id) throw new Error('Lyra peer identity changed');
    return row;
  }));
  const decision = lyraAdoptionDecision(peers, choice);
  if (decision.choices) return decision;
  const { owner, snapshot } = decision;
  for (const row of [...peers].sort((a,b) => Number(b.device === owner) - Number(a.device === owner))) {
    if (!row.prepared) await prepare(row.device, {owner, snapshot, localSnapshot:row.snapshot});
    else if (row.owner !== owner) throw new Error('Existing Lyra grant disagrees with adoption');
  }
  for (const id of devices) await reconcile(id, {owner});
  return decision;
}
