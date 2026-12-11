import path from 'node:path';
import { access, readFile } from 'node:fs/promises';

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
