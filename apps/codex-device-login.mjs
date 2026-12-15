import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

export function deviceLogin({launch=spawn, bin, invalidate=()=>{}} = {}) {
  let pending;
  let running;
  function start() {
    if (pending) return pending;
    const {command,args,env:binEnv} = bin();
    const child = launch(command,[...args,'login','--device-auth'],{stdio:['ignore','pipe','pipe'],windowsHide:true,env:binEnv});
    running = child;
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
        running = null;
        invalidate();
        reject(Error('Could not start ChatGPT sign-in. Check device code login in your ChatGPT security settings.'));
      });
    });
    return pending;
  }
  function cancel() {
    if (!running) return Promise.resolve();
    const child = running;
    return new Promise(resolve => {
      child.once('close',resolve);
      child.kill();
    });
  }
  return {start, cancel, active:() => Boolean(pending)};
}
