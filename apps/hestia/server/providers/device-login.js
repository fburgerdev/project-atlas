// Let the CLI on the active Hestia host hold the session. A browser only
// needs the short-lived user code. Never return arbitrary CLI output or URLs.
import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { codexBin, forgetLoginStatus, loginStatus } from './codex.js';

export function deviceLogin({launch=spawn, bin=codexBin, invalidate=forgetLoginStatus} = {}) {
  let pending;
  function start() {
    if (pending) return pending;
    const {command,args} = bin();
    const child = launch(command,[...args,'login','--device-auth'],{stdio:['ignore','pipe','pipe'],windowsHide:true});
    pending = new Promise((resolve,reject) => {
      let output = '';
      let issued = false;
      const timer = setTimeout(() => child.kill(),15*60_000);
      const wait = setTimeout(() => child.kill(),30000);
      function read(chunk) {
        if (issued) return;
        output = (output + chunk).slice(-8192);
        const text = stripVTControlCharacters(output);
        const code = /https:\/\/auth\.openai\.com\/codex\/device\s[\s\S]{0,500}?\b([A-Z0-9]{4,6}-[A-Z0-9]{4,6})(?=\s)/.exec(text)?.[1];
        if (!code) return;
        issued = true;
        output = '';
        clearTimeout(wait);
        resolve({code});
      }
      child.stdout.on('data',read);
      child.stderr.on('data',read);
      child.on('error',() => {}); // Node emits close after a spawn error.
      child.once('close',() => {
        clearTimeout(wait);
        clearTimeout(timer);
        pending = null;
        invalidate();
        reject(Error('Could not start ChatGPT sign-in. Check device code login in your ChatGPT security settings.'));
      });
    });
    return pending;
  }
  return {start, active:() => Boolean(pending)};
}

const flow = deviceLogin();
export const signingIn = flow.active;
export async function beginLogin() {
  if ((await loginStatus({maxAgeMs:0})).signedIn) return {signedIn:true};
  return flow.start();
}
