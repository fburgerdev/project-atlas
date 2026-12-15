import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import readline from 'node:readline';
import { deviceLogin } from '../codex-device-login.mjs';
import { codexProfileEnv } from '../codex-profile.mjs';

const initial = () => ({ accounts: [], default: 'existing', assignment: 'default' });
const normalizedEmail = email => typeof email === 'string' ? email.trim().toLowerCase() : '';

export function assignedChatGPT(state) {
  return state.assignment === 'default' ? state.default : state.assignment;
}

function accountById(state, id) {
  const account = state.accounts.find(row => row.id === id);
  if (!account) throw Error('ChatGPT connection no longer exists.');
  return account;
}

export function changeChatGPT(state, change) {
  switch (change.action) {
    case 'add': {
      const email = normalizedEmail(change.email);
      const name = typeof change.name === 'string' ? change.name.trim() : '';
      if (!name || name.length > 80 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        throw Error('Enter a connection name and the ChatGPT account email.');
      if (state.accounts.some(row => row.email === email)) throw Error('That ChatGPT email already has a connection.');
      const account = {id:randomUUID(), name, email};
      state.accounts.push(account);
      break;
    }
    case 'default':
      if (!['existing','none'].includes(change.id)) accountById(state, change.id);
      state.default = change.id;
      break;
    case 'assign':
      if (!['default','none'].includes(change.id)) accountById(state, change.id);
      state.assignment = change.id;
      break;
    case 'remove':
      accountById(state, change.id);
      state.accounts = state.accounts.filter(row => row.id !== change.id);
      if (state.default === change.id) state.default = 'none';
      if (state.assignment === change.id) state.assignment = 'none';
      break;
    default:
      throw Error('Unknown ChatGPT connection action.');
  }
  return state;
}

// Ask Codex for its account identity without reading or returning its credentials.
function probeAccount({command,args,env}, cwd) {
  return new Promise((resolve,reject) => {
    const child = spawn(command,[...args,'app-server'],{cwd,env,stdio:['pipe','pipe','ignore'],windowsHide:true});
    const lines = readline.createInterface({input:child.stdout});
    const finish = (error, account) => {
      clearTimeout(timer);
      lines.close();
      child.kill();
      if (error) reject(Error('Could not verify the local ChatGPT account.'));
      else resolve(account);
    };
    const timer = setTimeout(() => finish(true), 5000);
    child.once('error', () => finish(true));
    child.once('exit', () => finish(true));
    child.stdin.on('error', () => finish(true));
    const send = msg => child.stdin.write(JSON.stringify(msg) + '\n');
    lines.on('line', line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.id === 1 && !msg.error) {
        send({method:'initialized'});
        send({id:2,method:'account/read',params:{refreshToken:false}});
      } else if (msg.id === 1 || msg.id === 2) {
        finish(msg.error || msg.id === 1, msg.result?.account);
      }
    });
    send({id:1,method:'initialize',params:{clientInfo:{name:'atlas',title:'Atlas',version:'1'}}});
  });
}

export function chatgptConnections({file, profiles, hestiaDir, director, owner, request, localOnly,
  installCodex, probe = probeAccount}) {
  const flows = new Map();
  function receive(change = {}) {
    const apply = () => {
      let state;
      try { state = JSON.parse(readFileSync(file, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; state = initial(); }
      if (change.action) {
        changeChatGPT(state, change);
        mkdirSync(path.dirname(file), {recursive:true});
        writeFileSync(file + '.tmp', JSON.stringify(state, null, 2) + '\n', {mode:0o600,flush:true});
        renameSync(file + '.tmp',file);
      }
      return state;
    };
    return localOnly ? apply() : director.run(apply);
  }
  async function policy(change = {}) {
    if (localOnly || director.status().active) return receive(change);
    const peer = await owner();
    return request(peer,change);
  }
  function bin(id) {
    if (!hestiaDir) throw Error('Install Hestia to manage ChatGPT on this device.');
    const env = codexProfileEnv(profiles,id);
    const override = process.env.APP_AI_CODEX_BIN;
    const require = createRequire(path.join(hestiaDir,'package.json'));
    const args = override ? [] : [require.resolve('@openai/codex/bin/codex.js')];
    mkdirSync(env.CODEX_HOME,{recursive:true,mode:0o700});
    try {
      writeFileSync(path.join(env.CODEX_HOME,'config.toml'),
        'cli_auth_credentials_store = "file"\nforced_login_method = "chatgpt"\n',{flag:'wx',mode:0o600});
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
    return {command:override || process.execPath,args,env};
  }
  async function status(account) {
    if (!existsSync(path.join(profiles,account.id))) return 'signed-out';
    try {
      const actual = await probe(bin(account.id),hestiaDir);
      if (!actual) return 'signed-out';
      return actual.type === 'chatgpt' && normalizedEmail(actual.email) === account.email ? 'connected' : 'different-account';
    } catch { return 'unavailable'; }
  }
  async function operate(state, action, id) {
    const account = accountById(state,id);
    if (action === 'status') return {status:await status(account),pending:flows.get(id)?.active() ?? false};
    if (action === 'login') {
      try { bin(id); }
      catch (error) {
        if (error.code !== 'MODULE_NOT_FOUND' || !await installCodex?.())
          throw Error('Install Hestia on this device before signing in.');
      }
      const current = await status(account);
      if (current === 'connected') return {status:current};
      if (current !== 'signed-out') throw Error('Sign out of the other account or check the Codex installation on this device.');
      if (!flows.has(id)) flows.set(id,deviceLogin({bin:()=>bin(id)}));
      return flows.get(id).start();
    }
    if (action === 'logout') {
      await flows.get(id)?.cancel();
      if (!existsSync(path.join(profiles,id))) return {status:'signed-out'};
      const {command,args,env} = bin(id);
      await new Promise((resolve,reject) => execFile(command,[...args,'logout'],{env,timeout:10000,windowsHide:true},
        error => error ? reject(Error('Codex could not sign out on this device.')) : resolve()));
      return {status:'signed-out'};
    }
    throw Error('Unknown ChatGPT sign-in action.');
  }
  async function requireReady(state, device = 'this device') {
    const id = assignedChatGPT(state);
    if (id === 'existing' || id === 'none') return id;
    const account = accountById(state,id);
    if (await status(account) !== 'connected')
      throw Error('Sign in to ChatGPT · ' + account.name + ' on ' + device + ' in Atlas Connections before continuing.');
    return id;
  }
  return { receive, policy, operate, requireReady, status };
}
