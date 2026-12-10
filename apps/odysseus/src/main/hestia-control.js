'use strict';
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function webUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error();
  return url.href;
}

function startHestiaControl({ openHome, listTabIds, contentsFor, directory = path.join(os.homedir(), '.atlas-odysseus') }) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const endpoint = path.join(directory, 'hestia-endpoint');
  const name = 'odysseus-' + randomUUID();
  const token = randomUUID();
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : path.join(directory, name);
  const grants = new Map();
  function revoke(id) {
    const grant = grants.get(id);
    grants.delete(id);
    if (grant?.pending && !grant.contents.isDestroyed()) grant.contents.stop();
  }
  async function dispatch({ action, url, handle }) {
    if (action === 'open-home') {
      await openHome(webUrl(url));
      return { opened: true };
    }
    if (action === 'list') {
      const tabs = [];
      for (const id of listTabIds()) {
        const contents = contentsFor(id);
        if (!contents || contents.isDestroyed()) continue;
        if (grants.get(id)?.contents !== contents) {
          revoke(id);
          grants.set(id, { contents, handle: randomUUID(), pending: 0 });
        }
        let origin = '';
        try { origin = new URL(webUrl(contents.getURL())).origin; } catch {}
        tabs.push({ handle: grants.get(id).handle, origin });
      }
      return { tabs };
    }
    if (action !== 'navigate') throw Error();
    const target = webUrl(url);
    for (const [id, grant] of grants) {
      if (grant.handle !== handle) continue;
      if (contentsFor(id) !== grant.contents || grant.contents.isDestroyed()) { revoke(id); break; }
      grant.pending++;
      try {
        await grant.contents.loadURL(target);
        if (grants.get(id) !== grant || contentsFor(id) !== grant.contents) throw Error();
        return { navigated: true };
      } finally { grant.pending--; }
    }
    throw Error();
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers.authorization !== 'Bearer ' + token || req.method !== 'POST' || req.url !== '/' || req.headers['content-type'] !== 'application/json') throw Error();
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 16384) throw Error();
        chunks.push(chunk);
      }
      res.end(JSON.stringify(await dispatch(JSON.parse(Buffer.concat(chunks).toString()))));
    } catch { res.writeHead(400).end('Odysseus could not complete this request.'); }
  });
  server.on('error', () => console.warn('Hestia browser connection unavailable.'));
  server.listen(socket, () => {
    const tmp = endpoint + '.' + name;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ socketPath: socket, token }), { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, endpoint);
    } catch {
      fs.rmSync(tmp, { force: true });
      server.close();
      console.warn('Hestia browser connection unavailable.');
    }
  });
  function close() {
    for (const id of grants.keys()) revoke(id);
    try { if (JSON.parse(fs.readFileSync(endpoint, 'utf8')).token === token) fs.unlinkSync(endpoint); } catch {}
    server.close();
  }
  return { revoke, close };
}
module.exports = { startHestiaControl };
