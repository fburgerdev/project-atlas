import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Model the OS registration in the child process's private profile and PATH.
export async function directorServiceFixture(dir,root) {
  if (process.platform === 'win32') {
    const startup = path.join(dir,'Microsoft','Windows','Start Menu','Programs','Startup');
    await fs.mkdir(startup,{recursive:true});
    const launcher = root ? path.join(root,'deploy','windows','run.cmd') : fileURLToPath(new URL('../../deploy/windows/run.cmd',import.meta.url));
    const file = path.join(startup,'Atlas.vbs');
    const enable = () => fs.writeFile(file,'CreateObject("WScript.Shell").Run """' + launcher + '""", 0, False');
    await enable();
    return {env:{APPDATA:dir},enable,disable:() => fs.unlink(file)};
  }
  const bin = path.join(dir,'service-bin');
  await fs.mkdir(bin,{recursive:true});
  const file = path.join(bin,'systemctl');
  const enable = () => fs.writeFile(file,'#!/bin/sh\necho UnitFileState=enabled\necho ActiveState=active\necho MainPID=$PPID\necho Restart=on-failure\n',{mode:0o755});
  await enable();
  return {env:{PATH:bin+path.delimiter+process.env.PATH},enable,disable:() => fs.writeFile(file,'#!/bin/sh\nexit 1\n')};
}
