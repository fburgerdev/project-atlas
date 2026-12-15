// Signs this computer in to Claude with your Claude subscription, using the copy of
// Claude Code that ships inside the Agent SDK. Run once:  npm run login
// "npm run login -- status" shows whether you are signed in.
//
// ChatGPT (Codex, for the small jobs when Settings → General says so), with your ChatGPT
// subscription:  npm run login -- codex      (a link and a code to enter in the browser,
// "npm run login -- codex status" shows whether it is. Use "codex logout" to sign
// out or "codex relogin" to sign out and start device sign-in again.

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

if (process.argv[2] === 'codex') {
  let script;
  try { script = require.resolve('@openai/codex/bin/codex.js'); } catch {
    console.error('The Codex program that comes with the app was not found. Run "npm install" first.');
    process.exit(1);
  }
  const command = process.argv[3];
  if (command && !['status', 'logout', 'relogin'].includes(command)) {
    console.error('Use npm run login -- codex [status|logout|relogin]');
    process.exit(1);
  }
  const run = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: 'inherit' });
    child.on('error', (err) => { console.error(err.message); resolve(1); });
    child.on('exit', (code) => resolve(code ?? 1));
  });
  let code = 0;
  if (command === 'logout' || command === 'relogin') code = await run(['logout']);
  if (code === 0 && command !== 'logout') {
    code = await run(command === 'status' ? ['login', 'status'] : ['login', '--device-auth']);
  }
  process.exitCode = code;
} else {
  const file = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const candidates = [
    `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/${file}`,
    `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}-musl/${file}`,
  ];

  let bin = null;
  for (const candidate of candidates) {
    try {
      bin = require.resolve(candidate);
      break;
    } catch {
      // try the next one
    }
  }
  if (!bin) {
    console.error('The Claude program that comes with the app was not found. Run "npm install" first.');
    process.exit(1);
  }

  const action = process.argv[2] === 'status' ? ['auth', 'status'] : ['auth', 'login', '--claudeai'];
  spawn(bin, action, { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 0));
}
