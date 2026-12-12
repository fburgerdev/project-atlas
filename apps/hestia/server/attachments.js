import { attachmentKey, storageDevice } from '../../attachment-access.mjs';
import { DATA_DIR } from './config.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

export const device = storageDevice;
export const privateRoot = process.env.HESTIA_PRIVATE_UPLOADS || (process.env.NODE_TEST_CONTEXT ? path.join(DATA_DIR,'private') : path.join(os.homedir(), '.local','share','hestia-private',device));
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const types = {txt:'text/plain',md:'text/markdown',csv:'text/csv',json:'application/json',
  pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'};
export function describe(threadId,name,file) {
  const bytes = fs.readFileSync(file);
  const extension = path.extname(name).slice(1).toLowerCase();
  const type = Object.hasOwn(types,extension) ? types[extension] : 'application/octet-stream';
  let summary = null;
  if (type.startsWith('text/') || type === 'application/json') {
    try {
      const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/\s+/g,' ').trim();
      if (text && !text.includes('\0')) summary = text.split(/(?<=[.!?])\s+/).slice(0,2).join(' ').slice(0,420);
    } catch { /* unreadable */ }
  }
  const id = randomUUID();
  const metadata = { id, name, size:bytes.length, type, hash:digest(bytes), device, summary, summaryStatus:summary ? 'ready':'unavailable' };
  fs.writeFileSync(path.join(privateRoot,id+'.json'),JSON.stringify({threadId,...metadata}),{flag:'wx',mode:0o600});
  return metadata;
}

export function registerAttachments(app,json,store) {
  app.post('/api/private/attachments/:id/:action',json, (req,res) => {
    const key = attachmentKey();
    if (!key || req.headers.origin || !timingSafeEqual(Buffer.from(digest(req.headers.authorization || '')),Buffer.from(digest('Bearer ' + key)))) return res.sendStatus(403);
    const {id,action} = req.params;
    if (!/^[a-f0-9-]{36}$/.test(id)) return res.sendStatus(400);
    const {threadId,hash,device:source,receipt} = req.body;
    if (action !== 'fetch' && (!/^[a-f0-9-]{36}$/.test(receipt?.fileId) || !/^[a-f0-9-]{36}$/.test(receipt?.revision))) return res.sendStatus(400);
    if (action === 'locate') {
      const thread = store.getThread(threadId);
      const ref = thread && store.readMessages(threadId).flatMap(m => m.files || []).find(f => f.id === id);
      if (!ref || ref.hash !== hash || ref.device !== source || !receipt?.fileId || !receipt.revision || receipt.hash !== hash) return res.sendStatus(409);
      store.updateThread(threadId,{filed:{...thread.filed,[id]:receipt}});
      return res.sendStatus(200);
    }
    const index = path.join(privateRoot,id+'.json');
    if (source !== device || !fs.existsSync(index)) return res.sendStatus(404);
    const meta = JSON.parse(fs.readFileSync(index,'utf8'));
    if (meta.hash !== hash || meta.threadId !== threadId) return res.sendStatus(409);
    const file = path.join(privateRoot,threadId,meta.name);
    if (action === 'cleanup' && !fs.existsSync(file)) return res.sendStatus(200);
    if (!fs.lstatSync(file).isFile()) return res.sendStatus(409);
    const bytes = fs.readFileSync(file);
    if (digest(bytes) !== hash) return res.sendStatus(409);
    res.set('Cache-Control','no-store');
    if (action === 'fetch') return res.send(bytes);
    if (action !== 'cleanup' || receipt?.hash !== hash || !receipt.fileId || !receipt.revision) return res.sendStatus(409);
    fs.unlinkSync(file);
    res.sendStatus(200);
  });
}
