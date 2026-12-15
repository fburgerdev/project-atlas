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
// Extract representative sentences without handing private bytes to a provider.
function summarize(text) {
  const sentences = text.slice(0,60000).split(/(?<=[.!?])\s+/).filter(Boolean);
  const words = sentence => sentence.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [];
  const frequencies = new Map();
  for (const word of words(text.slice(0,60000))) frequencies.set(word,(frequencies.get(word) || 0) + 1);
  const scored = sentences.map((sentence,index) => {
    const terms = new Set(words(sentence));
    const sum = Array.from(terms).reduce((total,word) => total + (frequencies.get(word) || 0),0);
    return {index,sentence,score:sum / Math.sqrt(1 + terms.size)};
  });
  const result = scored.sort((a,b) => b.score-a.score).slice(0,2).sort((a,b) => a.index-b.index)
    .map(row => row.sentence).join(' ');
  return result.length > 420 ? result.slice(0,419) + '…' : result;
}

export function uploadMetadata(name,bytes) {
  const extension = path.extname(name).slice(1).toLowerCase();
  const type = Object.hasOwn(types,extension) ? types[extension] : 'application/octet-stream';
  let summary = null;
  if (type.startsWith('text/') || type === 'application/json') {
    try {
      const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/\s+/g,' ').trim();
      if (text && !text.includes('\0')) summary = summarize(text);
    } catch { /* unreadable */ }
  }
  return { name, size:bytes.length, type, hash:digest(bytes), summary, summaryStatus:summary ? 'ready':'unavailable' };
}

export function describe(threadId,name,file) {
  const id = randomUUID();
  const metadata = {id,device,...uploadMetadata(name,fs.readFileSync(file))};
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
    const thread = store.getThread(threadId);
    const mail=thread?.mailFiles?.find(f=>f.filing?.id===id)?.filing;
    if (action === 'locate') {
      const ref = mail || thread && store.readMessages(threadId).flatMap(m => m.files || []).find(f => f.id === id);
      if (!ref || ref.hash !== hash || ref.device !== source || !receipt?.fileId || !receipt.revision || receipt.hash !== hash) return res.sendStatus(409);
      store.updateThread(threadId,{filed:{...thread.filed,[id]:receipt}});
      return res.sendStatus(200);
    }
    if(mail) {
      if(source!==device || mail.device!==device || mail.hash!==hash) return res.sendStatus(409);
      // The workbench copy may still be open in this thread. Keep it
      // until the workbench itself is removed.
      if(action==='cleanup' && receipt?.hash===hash) return res.sendStatus(200);
      const file=store.mailFilePath(threadId,mail.name);
      if(action!=='fetch' || !file || !fs.lstatSync(file).isFile()) return res.sendStatus(404);
      const bytes=fs.readFileSync(file);
      if(digest(bytes)!==hash) return res.sendStatus(409);
      res.set('Cache-Control','no-store');
      return res.send(bytes);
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
