import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const directory = path.join(os.homedir(), '.atlas-odysseus');
export async function browserRequest(command, dir = directory) {
  const { socketPath, token } = JSON.parse(await fs.readFile(path.join(dir, 'hestia-endpoint'), 'utf8'));
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: '/', method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(30000) }, async res => {
      try {
        if (res.statusCode !== 200) { res.resume(); throw Error('Tab control expired or navigation failed. List the handed-off tabs again.'); }
        let body = '';
        for await (const chunk of res) body += chunk;
        resolve(JSON.parse(body));
      } catch (err) { reject(err); }
    });
    req.on('error', reject);
    req.end(JSON.stringify(command));
  });
}

export async function openBrowserLink(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('Invalid web address.');
  const request = () => browserRequest({ action: 'open-home', url: url.href });
  const unavailable = err => ['ENOENT', 'ECONNREFUSED'].includes(err.code);
  try { return await request(); } catch (err) { if (!unavailable(err)) throw err; }
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) throw Error('Open Odysseus on this computer first.');
  const exe = path.join(process.env.LOCALAPPDATA, 'Programs', 'app-browser', 'Odysseus.exe');
  await fs.access(exe);
  const child = spawn(exe, [], { detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
  child.unref();
  for (let i = 0; i < 50; i++) {
    await delay(200);
    try { return await request(); } catch (err) { if (!unavailable(err)) throw err; }
  }
  throw Error('Odysseus did not start in time.');
}
