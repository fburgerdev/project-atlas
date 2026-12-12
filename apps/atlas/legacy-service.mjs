// The original Atlas installer wrote one user unit per app. Only the exact
// generated recipe is eligible for automatic retirement. Discovery and
// preflight are read-only. The coordinator calls retire after journaling
// the reservation, before it tells the sender to drain.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { unitFile } from './deploy-script.mjs';
import { contractFor, lifecycleFor } from './transfer-contracts.mjs';

const properties = 'LoadState,FragmentPath,DropInPaths,NeedDaemonReload,ActiveState,UnitFileState,MainPID,TriggeredBy';
const inactive = state => ['inactive','failed'].includes(state.ActiveState) && state.MainPID === '0';

export async function inspectLegacyService({app,manifest,file,run,env=process.env,home=os.homedir()}) {
  const name = 'app-' + app;
  const unit = name + '.service';
  const contract = contractFor(app);
  const refuse = why => {
    throw Error(manifest.name + ' has an independent systemd service. ' + why +
      ' Check systemctl --user status ' + unit + ' on the destination.');
  };
  if (!contract || lifecycleFor(app) !== 'http-ipc-v1' || manifest.linux?.start !== 'node server.mjs' ||
      path.basename(file) !== unit) refuse('No automatic migration for this service.');
  const workdir = 'project-atlas/apps/' + app;
  const read = async () => {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.size > 16384)
      refuse('The unit is linked or has unexpected ownership or size.');
    const text = await fs.readFile(file,'utf8');
    const about = /^Description=(.+) \(app-[a-z0-9-]+, installed by Atlas\)$/m.exec(text)?.[1];
    if (!about || text !== unitFile({name,manifest,port:manifest.port,about,workdir}))
      refuse('The unit differs from the original Atlas installer. Custom units are left alone.');
    return text;
  };
  const show = async () => {
    const result = await run('systemctl',['--user','show',unit,'--property=' + properties]);
    const s = Object.fromEntries(result.out.trim().split('\n').map(line => {
      const i = line.indexOf('=');
      return [line.slice(0,i),line.slice(i+1)];
    }));
    if (!result.ok || s.LoadState !== 'loaded' || s.FragmentPath !== file || s.DropInPaths ||
        s.TriggeredBy || s.NeedDaemonReload !== 'no' || !['enabled','disabled'].includes(s.UnitFileState))
      refuse('Cannot verify an unmodified, current user unit.');
    return s;
  };
  const original = await read();
  const state = await show();
  const active = !inactive(state);
  if (active) {
    // An old writer with its own portable state needs a separate data
    // reconciliation. Service-only apps keep the same device-local data.
    if (!contract.serviceOnly) refuse('Stop and reconcile the existing app data first.');
    if (state.ActiveState !== 'active' || !/^[1-9]\d*$/.test(state.MainPID))
      refuse('The service is changing state. Retry when it settles.');
    const proc = '/proc/' + state.MainPID;
    const [cwd,exe,cmd,environment] = await Promise.all([
      fs.realpath(proc + '/cwd'),fs.realpath(proc + '/exe'),fs.readFile(proc + '/cmdline','utf8'),
      fs.readFile(proc + '/environ','utf8'),
    ]).catch(() => refuse('Cannot verify the running process.'));
    const argv = cmd.split('\0').filter(Boolean);
    const value = key => environment.split('\0').find(v => v.startsWith(key+'='))?.slice(key.length+1);
    if (cwd !== path.join(home,workdir) || path.basename(exe) !== 'node' || argv.length !== 2 ||
        path.resolve(cwd,argv[1]) !== path.join(cwd,'server.mjs') || value('HOME') !== home ||
        value('PORT') !== String(manifest.port)) refuse('The running process differs from the installed recipe.');
    for (const [key,setting] of Object.entries(manifest.env || {})) {
      if (value(key) !== String(setting).replaceAll('{port}',manifest.port))
        refuse('The running service overrides ' + key + '.');
    }
    for (const key of Object.keys(manifest.local?.env || {})) {
      if (value(key) && value(key) !== env[key]) refuse('Preserve the existing ' + key + ' setting in Atlas first.');
    }
    const dataKey = app.toUpperCase() + '_DATA';
    if ((value(dataKey) || '') !== (env[dataKey] || '')) refuse('Preserve the existing ' + dataKey + ' setting in Atlas first.');
    if (contract.loginEnv && value(contract.loginEnv) && value(contract.loginEnv) !== env[contract.loginEnv])
      refuse('Preserve the existing ' + contract.loginEnv + ' setting in Atlas first.');
  }
  const archive = file + '.atlas-retired';
  await fs.lstat(archive).then(() => refuse('A previous service backup already exists.'),error => {
    if (error.code !== 'ENOENT') throw error;
  });
  async function retire() {
    const now = await show();
    if (await read() !== original || state.ActiveState !== now.ActiveState ||
        state.MainPID !== now.MainPID || state.UnitFileState !== now.UnitFileState)
      refuse('The service changed during handover. Retry.');
    if (now.UnitFileState === 'enabled' || active) {
      const action = now.UnitFileState === 'enabled' ? ['disable','--now'] : ['stop'];
      if (!(await run('systemctl',['--user',...action,unit],90000)).ok)
        refuse('Could not stop and disable the old Atlas unit.');
    }
    const stopped = await show();
    if (!inactive(stopped) || stopped.UnitFileState !== 'disabled' || await read() !== original)
      refuse('The service did not stay stopped and disabled.');
    // Never overwrite an archive created while preflight was in progress.
    await fs.link(file,archive);
    await fs.unlink(file);
    try {
      if (!(await run('systemctl',['--user','daemon-reload'])).ok) refuse('Could not reload user services.');
      const check = await run('systemctl',['--user','show',unit,'--property=LoadState,ActiveState,MainPID']);
      if (!/^LoadState=not-found$/m.test(check.out) || /^ActiveState=(?!inactive$|failed$)/m.test(check.out) ||
          /^MainPID=(?!0$)/m.test(check.out)) refuse('Another unit still provides this service.');
    } catch (error) {
      // Preserve the guard for retries without replacing a new unit.
      await fs.link(archive,file);
      await fs.unlink(archive);
      await run('systemctl',['--user','daemon-reload']);
      throw error;
    }
  }
  return {active,retire};
}
