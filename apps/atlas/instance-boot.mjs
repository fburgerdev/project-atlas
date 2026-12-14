import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const exec = promisify(execFile);

export function unitText(dir, node = process.execPath, envPath = process.env.PATH) {
  function quote(text) {
    if (/[\r\n\0]/.test(text)) throw Error('Unsupported path for startup');
    return '"' + text.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('%','%%') + '"';
  }
  return `# Managed by Atlas for ${quote(dir)}
[Unit]
Description=Atlas workspace ${path.basename(dir)}
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=${dir.replaceAll('%','%%')}
Environment=${quote('PATH='+envPath)}
ExecStart=${quote(node)} ${quote(path.join(dir,'start.mjs').replaceAll('$','$$'))}
Restart=on-failure
RestartSec=10
KillMode=mixed
TimeoutStopSec=150
UMask=0077

[Install]
WantedBy=default.target
`;
}

// Use the same per-user shortcut as the original manual setup. Never replace
// a shortcut that launches a different workspace.
const windows = `
$ErrorActionPreference = 'Stop'
$file = Join-Path ([Environment]::GetFolderPath('Startup')) ("Atlas-" + $env:BOOT_NAME + ".lnk")
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($file)
$arguments = '"' + (Join-Path $env:BOOT_DIR 'start.mjs') + '"'
$exists = Test-Path -LiteralPath $file
if ($exists -and $shortcut.Arguments -ne $arguments) { throw 'Another shortcut uses this name' }
if ($env:BOOT_MODE -eq 'enable') {
  $shortcut.TargetPath = $env:BOOT_NODE
  $shortcut.Arguments = $arguments
  $shortcut.WorkingDirectory = $env:BOOT_DIR
  $shortcut.WindowStyle = 7
  $shortcut.Save()
} elseif ($env:BOOT_MODE -eq 'disable' -and $exists) {
  Remove-Item -LiteralPath $file
}
if (Test-Path -LiteralPath $file) { 'yes' } else { 'no' }
`;

export async function startup(dir, mode='status', {launch=false, execute=exec}={}) {
  const name = path.basename(dir);
  if (!/^[a-z][a-z0-9-]{0,47}$/.test(name) || !['enable','disable','status'].includes(mode))
    throw Error('Invalid startup request');
  await fs.access(path.join(dir,'start.mjs'));
  if (process.platform === 'win32') {
    const result = await execute('powershell.exe',['-NoProfile','-NonInteractive','-Command',windows],{
      env:{...process.env,BOOT_NAME:name,BOOT_DIR:dir,BOOT_NODE:process.execPath,BOOT_MODE:mode},windowsHide:true,timeout:15000
    }).catch(() => { throw Error('Cannot manage the Atlas sign-in shortcut. Check the Windows Startup folder for a conflicting shortcut.'); });
    return result.stdout.trim() === 'yes';
  }
  if (process.platform !== 'linux') throw Error('Automatic startup supports Windows and Linux');
  const unit = 'atlas-instance-'+name+'.service';
  const file = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(),'.config'),'systemd/user',unit);
  const old = await fs.readFile(file,'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; });
  const body = unitText(dir);
  if (old !== undefined && old.split('\n')[0] !== body.split('\n')[0]) throw Error('Another service uses '+unit);
  const run = async (bin,...args) => (await execute(bin,args,{timeout:30000})).stdout.trim();
  const ctl = (...args) => run('systemctl','--user',...args);
  const linger = () => run('loginctl','show-user',String(process.getuid()),'--property=Linger','--value').then(s=>s==='yes',()=>false);
  if (mode === 'disable' && old) await ctl('disable',unit);
  if (mode === 'enable') {
    if (!await linger()) {
      const args = ['enable-linger',String(process.getuid())];
      await run('loginctl',...args).catch(()=>run('sudo','-n','loginctl',...args)).catch(()=>{});
      if (!await linger()) throw Error('Linux needs permission to keep this user’s services running after logout (loginctl enable-linger)');
    }
    await fs.mkdir(path.dirname(file),{recursive:true});
    if (old !== body) {
      const temp = file+'.'+process.pid;
      await fs.writeFile(temp,body,{mode:0o600,flag:'wx'});
      await fs.rename(temp,file);
    }
    await ctl('daemon-reload');
    await ctl('enable',...(launch ? ['--now'] : []),unit);
  }
  const enabled = (await ctl('is-enabled',unit).catch(()=>'')) === 'enabled' && await linger();
  if (mode === 'enable' && (!enabled || launch && (await ctl('is-active',unit)) !== 'active'))
    throw Error('Could not verify Linux startup for '+unit);
  return enabled;
}

// An adopted Director must keep the service identity checked during
// handovers. Do not register another process against the same journals.
export async function profileStartup(profile, mode='status', {execute=exec}={}) {
  if (!['enable','disable','status','start'].includes(mode)) throw Error('Invalid startup request');
  if (process.platform === 'linux') {
    const unit=profile.unit;
    if (!/^[\w@.-]+\.service$/.test(unit)) throw Error('Invalid Atlas unit');
    const ctl = (...args) => execute('systemctl',['--user',...args],{timeout:30000});
    if (mode !== 'status') await ctl(mode,unit);
    return ctl('is-enabled',unit).then(r=>r.stdout.trim()==='enabled',()=>false);
  }
  if (process.platform !== 'win32') throw Error('Unsupported profile platform');
  const script=path.join(profile.repo,'apps','atlas','deploy','windows','run.cmd');
  await fs.access(script);
  const file=path.join(process.env.APPDATA,'Microsoft','Windows','Start Menu','Programs','Startup','Atlas.vbs');
  const body='CreateObject("WScript.Shell").Run """'+script+'""", 0, False';
  const old=await fs.readFile(file,'utf8').catch(e=>{if(e.code!=='ENOENT') throw e;});
  if (old!==undefined && old.trim().toLowerCase()!==body.toLowerCase()) throw Error('Another launcher uses Atlas.vbs');
  if (mode==='enable' && old===undefined) await fs.writeFile(file,body+'\r\n',{flag:'wx'});
  if (mode==='disable' && old!==undefined) await fs.unlink(file);
  if (mode==='start') await execute('cmd.exe',['/d','/c','run.cmd'],{cwd:path.dirname(script),windowsHide:true});
  return mode==='enable' || (mode!=='disable' && old!==undefined);
}
