import { execFile } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { privateRequest } from './client/private-request.mjs';
import { hubEndpoint } from './peer-routes.mjs';

const opName = /^[a-z][a-z0-9-]{0,40}$/;
function httpConfig(peer) {
  if (typeof peer?.token !== 'string' || peer.token.length < 32) return null;
  try {
    const url = new URL(peer.url);
    return !url.username && !url.password && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && url.hostname === '127.0.0.1')) ? peer : null;
  } catch { return null; }
}
function tokenMatches(header, token) {
  if (typeof header !== 'string' || typeof token !== 'string' || token.length < 32) return false;
  const expected = Buffer.from('Bearer ' + token), actual = Buffer.from(header);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// SSH authenticates the pinned host and OS account. The loopback secret stays on the remote host.
function viaSsh(target, device, op, body, execute) {
  if (!/^[a-z0-9][a-z0-9.@_-]*$/i.test(target)) throw new Error('Invalid director SSH target');
  const data = Buffer.from(JSON.stringify({ device, op, body })).toString('base64');
  const script = `
    const {device,op,body} = JSON.parse(Buffer.from('${data}','base64'));
    const path = require('node:path');
    const dir = process.env.ATLAS_DATA || path.join(process.env.LOCALAPPDATA || path.join(require('node:os').homedir(),'.local','share'),'atlas');
    const {port,token} = JSON.parse(require('node:fs').readFileSync(path.join(dir,'handover-loopback.json')));
    fetch('http://127.0.0.1:' + port + '/api/director/peer/' + op, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(30000),
      headers:{'Content-Type':'application/json','X-Atlas-Device':device,Authorization:'Bearer ' + token},
      body:JSON.stringify(body)
    }).then(async r => console.log(JSON.stringify({ok:r.ok,body:await r.json()}))).catch(() => process.exitCode = 1);
  `;
  return new Promise((resolve,reject) => {
    const child = execute('ssh', ['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
      '-o','ConnectTimeout=10',target,'node -'], {windowsHide:true, timeout:45000, maxBuffer:24 << 20}, (error,stdout) => {
      if (error) return reject(new Error('Cannot reach director peer over trusted SSH'));
      try {
        const reply = JSON.parse(stdout);
        if (!reply.ok) throw new Error(reply.body?.error || 'Director request rejected');
        resolve(reply.body);
      } catch (error) { reject(error); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(script);
  });
}

export function createDirectorTransport({device, peers, httpPeer = () => null, sshTarget = () => null,
  loopbackToken, fetchImpl = fetch, execute = execFile}) {
  const paired = [...peers];
  function config(id) {
    const peer = httpConfig(httpPeer(id));
    if (peer && paired.some(other => other !== id && httpPeer(other)?.token === peer.token))
      throw new Error('Director peers require distinct credentials');
    return peer;
  }
  function authenticate(req) {
    const id = req.headers['x-atlas-device'];
    if (req.headers.origin !== undefined || !paired.includes(id)) return null;
    const token = req.headers.authorization;
    if (sshTarget(id) && tokenMatches(token,loopbackToken) && privateRequest(req)) return id;
    return tokenMatches(token,config(id)?.token) ? id : null;
  }
  async function request(id,op,body = {}) {
    if (!paired.includes(id) || !opName.test(op)) throw new Error('Unknown director peer or operation');
    const peer = config(id);
    if (!peer) {
      const target = sshTarget(id);
      if (!target) throw new Error('No trusted transport to director peer');
      return viaSsh(target,device,op,body,execute);
    }
    const result = await fetchImpl(hubEndpoint(peer.url,'api/director/peer/'+op), {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(30000),
      headers:{'Content-Type':'application/json', 'X-Atlas-Device':device, Authorization:'Bearer ' + peer.token},
      body:JSON.stringify(body),
    });
    const data = await result.json();
    if (!result.ok) throw new Error(data?.error || 'Director request rejected');
    return data;
  }
  return { request, authenticate };
}
