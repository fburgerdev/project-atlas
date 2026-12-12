import cp from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import {syncBuiltinESMExports} from 'node:module';
import {promisify} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

const execute = cp.execFile;
const {SELF,OTHER,ATLAS_DATA,OTHER_DATA} = process.env;
const dns = id => id+'.test.ts.net';
cp.execFile = (bin,args,options,callback) => {
  if (bin === 'systemctl' && (args.includes('app-ktesios.service') || args.includes('daemon-reload'))) {
    const file = path.join(ATLAS_DATA,'systemd/user/app-ktesios.service');
    const disabled = path.join(ATLAS_DATA,'fixture-disabled');
    if (args[1] === 'disable') fs.writeFileSync(disabled,'');
    const out = fs.existsSync(file) ? [
      'LoadState=loaded','FragmentPath='+file,'NeedDaemonReload=no','ActiveState=inactive','MainPID=0',
      'UnitFileState='+(fs.existsSync(disabled) ? 'disabled' : 'enabled'),
    ].join('\n') : 'LoadState=not-found';
    queueMicrotask(() => callback(null,out,''));
    return;
  }
  if (bin === 'ssh') {
    if (args.at(-2) !== (process.env.FIXTURE_SSH_TARGET || dns(OTHER)) || !args.includes('StrictHostKeyChecking=yes')) throw Error('Unexpected SSH target');
    return execute(process.execPath,['-'],{...options,env:{...process.env,ATLAS_DATA:OTHER_DATA,
      ATLAS_PROJECT_REPO:'',LOCALAPPDATA:OTHER_DATA,HOME:OTHER_DATA}},callback);
  }
  if (bin === 'tailscale') {
    let value;
    if (args[0] === 'status') {
      const peer = id => ({HostName:id,DNSName:dns(id)+'.',Online:true,UserID:1});
      value = {BackendState:'Running',Self:peer(SELF),User:{1:{LoginName:'owner@example.test'}},Peer:{other:peer(OTHER)}};
    } else {
      const file = path.join(ATLAS_DATA,'fixture-serve.json');
      value = JSON.parse(fs.readFileSync(file));
      if (args[1] !== 'status') {
        if (fs.existsSync(path.join(ATLAS_DATA,'fixture-deny-serve'))) {
          queueMicrotask(() => callback(Error('Permission denied'),'','Permission denied. Use sudo'));
          return;
        }
        const port = Number(args[2].split('=')[1]);
        if (value.TCP[port]) throw Error('Existing fixture route overwritten');
        value.TCP[port] = {HTTPS:true};
        value.Web[dns(SELF)+':'+port] = {Handlers:{'/':{Proxy:args[3]}}};
        fs.writeFileSync(file,JSON.stringify(value));
      }
    }
    queueMicrotask(() => callback(null,JSON.stringify(value),''));
    return;
  }
  if (bin === 'git' && args.includes('--dry-run') && fs.existsSync(path.join(ATLAS_DATA,'fixture-deny-push'))) {
    queueMicrotask(() => callback(Error('Fixture rejected write access'),'',''));
    return;
  }
  if (fs.existsSync(path.join(ATLAS_DATA,'fixture-use-gh'))) {
    if (bin === 'gh' && args.join(' ') === 'auth status --hostname github.com') {
      queueMicrotask(() => callback(null,'Fixture account authenticated',''));
      return;
    }
    if (bin === 'git' && args.includes('--dry-run') && !Object.values(options.env || {}).includes('!gh auth git-credential')) {
      queueMicrotask(() => callback(Error('Service account requires GitHub CLI credentials'),'',''));
      return;
    }
  }
  if (process.env.ATLAS_FIXTURE_REAL_GIT && (['git','systemctl'].includes(bin) || [process.env.ATLAS_AGE,process.env.ATLAS_AGE_KEYGEN].includes(bin)))
    return execute(bin,args,options,callback);
  queueMicrotask(() => callback(Error('Fixture command unavailable'),'',''));
};
cp.execFile[promisify.custom] = (...args) => new Promise((resolve,reject) => {
  cp.execFile(...args,(error,stdout,stderr) => error ? reject(error) : resolve({stdout,stderr}));
});
const secureRequest = https.request;
https.request = (url,options,...rest) => {
  if (url?.hostname !== dns(OTHER) || options?.headers?.Upgrade !== 'websocket')
    return secureRequest(url,options,...rest);
  const status = JSON.parse(fs.readFileSync(path.join(OTHER_DATA,'fixture-serve.json')));
  const handlers = status.Web[url.hostname+':'+(url.port || 443)]?.Handlers || {};
  const mount = Object.keys(handlers).find(key => url.pathname.startsWith(key));
  if (!mount) throw Error('Missing fixture socket route');
  return http.request(new URL('/'+url.pathname.slice(mount.length).replace(/^\//,''),handlers[mount].Proxy),options);
};
syncBuiltinESMExports();
const request = globalThis.fetch;
globalThis.fetch = (input,init) => {
  const url = new URL(input);
  if (url.hostname === dns(OTHER)) {
    if (process.env.FIXTURE_INTERRUPT_BOOKMARK && url.pathname.endsWith('/peer/reconcile-lyra')) {
      delete process.env.FIXTURE_INTERRUPT_BOOKMARK;
      throw Error('fixture interrupted bookmark');
    }
    const status = JSON.parse(fs.readFileSync(path.join(OTHER_DATA,'fixture-serve.json')));
    const handlers = status.Web[url.hostname+':'+(url.port || 443)]?.Handlers || {};
    const mount = Object.keys(handlers).filter(key => url.pathname.startsWith(key)).sort((a,b) => b.length-a.length)[0];
    if (!mount) return Promise.resolve(new Response('Other service',{status:404}));
    const vault = url.pathname.endsWith('/peer/vault-merge');
    const mismatch = vault && fs.existsSync(path.join(ATLAS_DATA,'fixture-other-user'));
    const result = request(new URL('/'+url.pathname.slice(mount.length).replace(/^\//,'')+url.search,handlers[mount].Proxy),{...init,
      headers:{...init?.headers,'tailscale-user-login':mismatch ? 'other@example.test' : 'owner@example.test'}});
    const lost = path.join(ATLAS_DATA,'fixture-lose-vault-reply');
    if (vault && fs.existsSync(lost)) return result.then(async response => {
      if (!response.ok) return response;
      await response.text();
      fs.unlinkSync(lost);
      throw Error('Fixture lost the publication reply');
    });
    return result;
  }
  if (!['localhost','127.0.0.1'].includes(url.hostname)) throw Error('External fixture request');
  return request(input,init);
};
