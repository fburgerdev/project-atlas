import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as store from './store.js';
import { parseMail } from './mail.js';

class SaveError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function origin(value, service = false) {
  let url;
  try { url = new URL(value); } catch { /* missing configuration */ }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
    url.search || url.hash || (url.pathname !== '/' && !(service && url.pathname === '/api/apps/ktesios/'))) throw new SaveError(503, 'Set a valid Ktesios or Atlas service origin in Hestia.');
  return url.href.replace(/\/$/, '');
}

function relativePath(value) {
  return typeof value === 'string' && value.length > 0 && !/[\\:\x00-\x1f]/.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..');
}

async function serviceOrigin(config) {
  const configured = process.env.KTESIOS_URL || config.ktesios?.url;
  if (configured) return origin(configured);
  const atlas = origin(process.env.ATLAS_URL || config.atlas?.url || config.atlasUrl || config.vault?.atlasUrl || 'http://127.0.0.1:4700');
  let res;
  try {
    res = await fetch(atlas + '/api/discovery/ktesios', { redirect: 'error', signal: AbortSignal.timeout(5000) });
  } catch { /* unavailable */ }
  if (res?.status === 404) throw new SaveError(503, 'Install Ktesios on this device in Atlas, then save again.');
  if (!res?.ok) throw new SaveError(503, 'Start Atlas or set ktesios.url in Hestia’s config.json.');
  const app = await res.json().catch(() => null);
  if (app?.name !== 'ktesios') throw new SaveError(503, 'Check the Ktesios installation in Atlas.');
  return origin(app.url, true);
}

export async function receiveUpload(config,id,name,bytes) {
  const base = await serviceOrigin(config);
  const query = new URLSearchParams({id,name});
  const response = await fetch(base+'/api/uploads?'+query,{method:'POST',
    headers:{'Content-Type':'application/octet-stream'},body:bytes,redirect:'error',signal:AbortSignal.timeout(60000)});
  if (!response.ok) throw new SaveError(response.status,'Ktesios could not store the upload. Check its storage folder.');
  const ref = await response.json();
  if (ref.fileId !== id || !/^[a-f0-9-]{36}$/.test(ref.revision) || !/^[a-zA-Z0-9_-]+$/.test(ref.device))
    throw new SaveError(502,'Invalid Ktesios upload receipt.');
  return ref;
}

export async function attachmentBytes(config,file) {
  const ref = file.location;
  const origins = JSON.parse(process.env.KTESIOS_STORAGE_DEVICES || '{}');
  const base = ref.device && Object.hasOwn(origins,ref.device) ? origin(origins[ref.device]) : await serviceOrigin(config);
  const endpoint = base+'/files/'+encodeURIComponent(ref.fileId)+'/versions/'+encodeURIComponent(ref.revision);
  const response = await fetch(endpoint+(ref.device?'?'+new URLSearchParams({device:ref.device}):''),{redirect:'error',signal:AbortSignal.timeout(60000)});
  if (!response.ok) throw new SaveError(response.status,response.status === 410 ? 'Attachment permanently deleted.' : 'Attachment unavailable on '+(ref.device || 'Ktesios')+'.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== file.hash) throw new SaveError(409,'Attachment hash mismatch.');
  return bytes;
}

export async function saveToKtesios(config, threadId, { name, v, path: destination }) {
  if (!relativePath(name) || !Number.isSafeInteger(v) || v < 1) throw new SaveError(400, 'Choose a shown artifact version.');
  if (!relativePath(destination)) throw new SaveError(400, 'Enter a relative destination such as Manuals/Guide.pdf.');
  const info = store.listArtifacts(threadId).find(item => item.name === name);
  const version = info?.versions.find(item => item.v === v);
  const file = version && store.artifactPath(threadId, name, v);
  if (!file) throw new SaveError(404, 'This artifact version is unavailable.');
  if (info.mail || /\.(age|agekey)$/i.test(name) || /\.(age|agekey)$/i.test(destination)) throw new SaveError(400, 'Choose an ordinary file to save.');
  const root = path.dirname(store.artifactsDir(threadId));
  if (await fs.realpath(file) !== path.join(await fs.realpath(root), 'versions', path.basename(file)) ||
    !(await fs.lstat(file)).isFile()) throw new SaveError(400, 'Choose an ordinary artifact file.');
  const data = await fs.readFile(file);
  if (createHash('sha1').update(data).digest('hex') !== version.hash) throw new SaveError(409, 'The saved artifact version has changed. Reopen the file.');
  if (data.subarray(0, 3).toString() === '---' && parseMail(data.toString())) throw new SaveError(400, 'Use the mail card for this draft.');
  const base = await serviceOrigin(config);
  const endpoint = new URL(base + '/api/files');
  endpoint.searchParams.set('path', destination);
  const headers = { 'Content-Type': 'application/octet-stream' };
  let res;
  try {
    res = await fetch(endpoint, { method: 'POST', headers, body: data, redirect: 'error', signal: AbortSignal.timeout(60000) });
  } catch { throw new SaveError(503, 'Ktesios could not confirm the save. Check the file in Ktesios before retrying.'); }
  if (!res.ok) {
    const hint = res.status === 401 || res.status === 403 ? 'Check Hestia’s access to Ktesios.' :
      res.status === 409 ? 'Check the destination file or choose another name.' :
      res.status === 400 ? 'Check the destination path and storage settings in Ktesios.' : 'Open Ktesios and check that its storage folder is configured and available.';
    throw new SaveError(res.status, 'Ktesios returned ' + res.status + '. ' + hint);
  }
  const out = await res.json().catch(() => null);
  const segment = value => ['string', 'number'].includes(typeof value) && /^[a-zA-Z0-9_-]+$/.test(value);
  if (!segment(out?.id) || !segment(out.revision) || typeof out.path !== 'string') throw new SaveError(502, 'Check the destination in Ktesios. Its response was missing the file links.');
  const current = base + '/files/' + out.id;
  return { path: out.path, current, pinned: current + '/versions/' + out.revision };
}
