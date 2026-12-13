import path from 'node:path';
import { access, readFile } from 'node:fs/promises';

export async function verifyLyraService(options) {
  await verifyDirectorService(options);
  if (process.platform !== 'linux') return;
  await reconcileLyraUnits(options.run, options.prepare === true);
}

export async function reconcileLyraUnits(run, prepare) {
  for (const unit of ['app-music-ai-update.timer', 'app-music-ai-daily.timer', 'app-music-ai-plays.timer',
    'app-music-ai-update.service', 'app-music-ai-daily.service', 'app-music-ai-plays.service',
    'app-lyra.service', 'app-music-ai.service']) {
    const inspect = () => run('systemctl', ['--user', 'show', unit,
      '--property=LoadState,UnitFileState,ActiveState']);
    let result = await inspect();
    const parse = () => Object.fromEntries(result.out.trim().split(/\r?\n/).map(line => line.split('=')));
    let fields = parse();
    if (fields.LoadState === 'not-found') continue;
    if (prepare && result.ok && fields.LoadState === 'loaded' &&
        (!['inactive', 'failed'].includes(fields.ActiveState) || !['disabled','static','masked'].includes(fields.UnitFileState))) {
      const args = ['static','disabled'].includes(fields.UnitFileState) ? ['stop'] : ['disable','--now'];
      if (!(await run('systemctl', ['--user', ...args, unit])).ok) throw new Error('Cannot retire ' + unit);
      result = await inspect();
      fields = parse();
    }
    if (!result.ok || !['inactive', 'failed'].includes(fields.ActiveState) ||
        !['disabled', 'masked', 'static'].includes(fields.UnitFileState))
      throw new Error('Disable the independent Lyra unit ' + unit + ' before preparing this peer');
  }
}

export async function verifyDirectorService({root, run, unit = 'atlas.service'}) {
  if (process.platform === 'win32') {
    if (!process.env.APPDATA) throw new Error('Target Atlas requires a Windows startup profile');
    const startup = path.join(process.env.APPDATA, 'Microsoft','Windows','Start Menu','Programs','Startup','Atlas.vbs');
    const launcher = path.join(root,'deploy','windows','run.cmd');
    const expected = 'CreateObject("WScript.Shell").Run """' + launcher + '""", 0, False';
    const script = await readFile(startup,'utf8').catch(() => '');
    const present = await access(launcher).then(() => true, () => false);
    if (!present || script.trim().toLowerCase() !== expected.toLowerCase())
      throw new Error('Target Atlas requires its installed Windows login launcher');
    return;
  }
  if (process.platform === 'linux' && /^[a-zA-Z0-9][a-zA-Z0-9@_.-]*\.service$/.test(unit)) {
    const result = await run('systemctl',['--user','show',unit,'--property=UnitFileState,ActiveState,MainPID,Restart']);
    const fields = Object.fromEntries(result.out.trim().split(/\r?\n/).map(line => line.split('=')));
    if (result.ok && fields.UnitFileState === 'enabled' && fields.ActiveState === 'active'
      && Number(fields.MainPID) === process.pid && ['always','on-failure'].includes(fields.Restart)) return;
  }
  throw new Error('Target Atlas requires an enabled restartable service running this instance');
}

// A Hub with uncertain authority can display its local registry and the reason it is inactive.
export function inactiveDirector(device, peers, paired, reason) {
  function refuse() { throw new Error(reason); }
  return {status:() => ({device, peers, paired, reason, active:false, owner:null, phase:'inactive', epoch:null, pending:null}),
    run:refuse, receive:refuse, move:refuse, retry:refuse};
}

// A completed Hestia move leaves historical checkouts on the old machine.
// Ignore only that fenced profile when the incoming Director independently
// confirms the live worker. The target checks its own working directories.
export async function hestiaMovedToTarget({ device, target, record, worker, owner, report }) {
  if (!target || target === device || record?.phase !== 'away' || record.from !== device ||
      record.to !== target || owner !== target || !worker?.supported || worker.running || !worker.fenced) return false;
  const peer = await report(target);
  return peer?.device === target && peer.runtimeReady === true && Array.isArray(peer.workers) && peer.workers.includes('hestia');
}
