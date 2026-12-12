import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Verify the service manager's PID against the running process, not merely a
// service name or an HTTP response from whatever happens to own port 4800.
export async function inspectStandaloneLyra({ run, appDirs, dataDirs, defaultData, inspectLibrary,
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
    const dir = environment.split('\0').find(entry => entry.startsWith('MUSIC_DATA='))?.slice(11) || defaultData;
    if (!appDirs.includes(cwd) || path.basename(exe) !== 'node' || argv.length !== 2 ||
        path.resolve(cwd, argv[1]) !== path.join(cwd, 'server/index.js') || !dataDirs.includes(dir))
      throw new Error('Unverified standalone Lyra process');
    const library = await inspectLibrary(dir);
    if (!library.snapshot || !library.login) throw new Error('Standalone Lyra requires a library and Spotify login');
    found.push({ unit, pid:fields.MainPID, snapshot: library.snapshot });
  }
  if (found.length > 1) throw new Error('Multiple standalone Lyra processes');
  return found[0] || null;
}

export function lyraAdoptionDecision(peers, choice) {
  if (peers.length !== 2 || new Set(peers.map(p => p.device)).size !== 2 || peers.some(p => !p.device || !p.verified))
    throw new Error('Both verified Lyra devices are required');
  const candidates = peers.filter(p => p.snapshot);
  if (peers[0].homeId !== peers[1].homeId) throw new Error('Lyra peers use different data homes');
  if (JSON.stringify(peers[0].published) !== JSON.stringify(peers[1].published))
    throw new Error('Lyra peers disagree on the published revision');
  if (!candidates.length) throw new Error('No verified Lyra library');
  const owners = [...new Set(peers.map(p => p.owner).filter(Boolean))];
  if (owners.length > 1) throw new Error('Lyra ownership records disagree');
  if (peers.every(p => p.prepared)) {
    const active = candidates.find(row => row.device === owners[0]);
    if (!active) throw new Error('Cannot verify current Lyra owner');
    return {owner:active.device, snapshot:active.snapshot};
  }
  const pending = peers.find(p => p.intent)?.intent;
  if (pending) {
    const current = adoptionIntent(peers, pending.owner, pending.snapshot, pending.published);
    if (JSON.stringify(pending) !== JSON.stringify(current) ||
        peers.some(row => row.intent && JSON.stringify(row.intent) !== JSON.stringify(current)) ||
        !candidates.some(row => row.device === pending.owner && row.snapshot === pending.snapshot) ||
        (owners.length && owners[0] !== pending.owner) ||
        (choice && (choice.device !== pending.owner || choice.snapshot !== pending.snapshot)))
      throw new Error('Current Lyra libraries or authority differ from the interrupted adoption');
    return {owner:pending.owner, snapshot:pending.snapshot};
  }
  if (!owners.length && !candidates.some(p => p.standalone)) throw new Error('No verified running standalone Lyra');
  const distinct = new Set(candidates.map(p => p.snapshot));
  if (distinct.size > 1) {
    const observed = candidates.map(({device,snapshot,owner}) => [device,snapshot,owner]).sort(([a],[b]) => a.localeCompare(b));
    const evidence = createHash('sha256').update(JSON.stringify(observed)).digest('hex');
    if (!choice) return { choices: candidates.map(({ device, snapshot }) => ({ device, snapshot, evidence })) };
    if (choice.evidence !== evidence) throw new Error('Lyra libraries changed since the choice was displayed');
  }
  const selected = choice ? candidates.find(p => p.device === choice.device && p.snapshot === choice.snapshot)
    : owners.length ? candidates.find(p => p.device === owners[0]) : candidates.find(p => p.standalone);
  if (!selected || (owners.length && owners[0] !== selected.device)) throw new Error('Selected Lyra authority changed');
  return { owner: selected.device, snapshot: selected.snapshot };
}

function adoptionIntent(peers, owner, snapshot, published = peers[0].published ?? null) {
  const libraries = peers.map(row => ({device:row.device, snapshot:row.snapshot ?? null}))
    .sort((a,b) => a.device.localeCompare(b.device));
  return {owner, snapshot, homeId:peers[0].homeId ?? null, libraries, published};
}

// Both peers must finish inspection before either receives an adoption
// command. Only the owner starts a worker; both reconcile their bookmark.
export async function adoptLyraPair({ devices, inspect, preflight, prepare, reconcile, choice, onlyStandalone = false }) {
  const peers = await Promise.all(devices.map(async id => {
    const row = await inspect(id);
    if (row.device !== id || !row.verified) throw new Error('Lyra peer identity could not be verified');
    return row;
  }));
  if (onlyStandalone && !peers.some(row => row.verified && (row.standalone || row.intent))) return null;
  const decision = lyraAdoptionDecision(peers, choice);
  if (decision.choices) return decision;
  const { owner, snapshot } = decision;
  if (peers.some(row => row.device !== owner && row.bookmarkReady === false))
    throw new Error('The standby needs an HTTPS tailnet route to the selected Lyra owner');
  const ownerFirst = [...peers].sort((a,b) => Number(b.device === owner) - Number(a.device === owner));
  // An empty pair can be inspected without either device's Spotify login.
  // Once there is a library to adopt, verify both logins before any stop.
  if (preflight) await Promise.all(peers.map(async row => {
    const current = await preflight(row.device);
    if (JSON.stringify(current) !== JSON.stringify(row)) throw new Error('Lyra evidence changed before adoption');
  }));
  const intent = peers.find(row => row.intent)?.intent || adoptionIntent(peers, owner, snapshot);
  for (const row of ownerFirst) {
    if (!row.prepared) await prepare(row.device, {owner, snapshot, localSnapshot:row.snapshot,
      sourceProcess:row.sourceProcess || null, intent});
    else if (row.owner !== owner) throw new Error('Existing Lyra grant disagrees with adoption');
  }
  for (const row of ownerFirst) await reconcile(row.device, {owner});
  return decision;
}
