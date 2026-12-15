import {inspectText} from '../../atlas/guard.mjs';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as store from './store.js';
import { dismissedQuestions } from './dismissals.js';
import { redact, ensureExportRedaction } from './secrets.js';
import { log } from './config.js';

const visibleUserTurn = message => message.role === 'user' && (!message.auto || message.confirm || message.humanReply);

// Project only persisted, user-visible material. Drafts, model inputs, tools,
// copied spin-off history and worker threads never cross this boundary.
function examples(thread,artifact) {
  if(!/\.(?:md|txt)$/i.test(artifact.name)) return;
  const visible=artifact.versions.filter(v=>!thread.spunFrom || v.ts>=thread.createdAt);
  return visible.map(v=>{
    const author=v.by==='you'?'user':'assistant';
    const item={v:v.v,ts:v.ts,author};
    if(!Number.isSafeInteger(v.v) || !Number.isFinite(v.ts)) return null;
    const file=store.artifactPath(thread.id,artifact.name,v.v);
    const stat=file && fs.lstatSync(file,{throwIfNoEntry:false});
    if(!stat?.isFile() || stat.nlink!==1 || stat.size>512000) return item;
    const text=redact(fs.readFileSync(file,'utf8'));
    if(inspectText(text) || text.includes('\0')) return item;
    const limit=Math.max(128,Math.min(24000,Math.floor(60000/visible.length)));
    return {...item,text:text.slice(0,limit),excerpt:text.length>limit};
  }).filter(Boolean);
}

export function committedRecords() {
  const records = dismissedQuestions().filter(r => !store.getThread(r.threadId));
  for (const thread of store.listThreads()) {
    if (thread.stackOf || thread.kind === 'stack-merge' || store.isSampleUpload(thread)) continue;
    const add = (key, kind, author, text, ts, metadata = {}) => {
      if (!text) return;
      records.push({ id: 'hestia:' + thread.id + ':' + key, threadId: thread.id, source: 'hestia',
        project: redact(thread.project || ''), title: redact(thread.title || ''), kind, author, text: redact(text), ts, ...metadata });
    };
    if (thread.kind==='clarification' && thread.card?.source==='athena') {
      // Only the first complete, visible recommendation for each question revision.
      // Keep tool calls and the discussion out of feedback and human instructions.
      const published=new Set();
      for (const m of store.readMessages(thread.id)) {
        const revision=m.reviewFor?.revision;
        if (m.role!=='assistant' || !Number.isSafeInteger(revision) || published.has(revision)) continue;
        const advice=redact((m.parts || []).filter(p=>p.type==='text').map(p=>p.text).join('\n\n')).trim();
        if (!advice || inspectText(advice)) continue;
        published.add(revision);
        const current=revision===(thread.clarificationRevision || 0) && !thread.withdrawn;
        const answer=current && thread.card.answer;
        add('advice-'+revision,'turn','system',advice.slice(0,8000),m.ts,{
          automated:true,decision:{revision,question:redact(m.reviewFor.question),status:!current?'superseded':
            answer?'answered':'unanswered',...(answer && {answer:redact(answer.text || answer.choice)})}
        });
      }
    }
    if (thread.card?.type === 'clarification' && thread.card.answer) {
      const { choice, text } = thread.card.answer;
      add('answer', 'clarification-answer', 'user', text || choice, thread.doneAt, {
        clarificationId: thread.card.id, clarificationSource: thread.card.source, choice, question: redact(thread.card.question) });
    }
    const messages = thread.kind === 'card' || thread.kind === 'clarification' ? [] : store.readMessages(thread.id).slice(thread.spunAt || 0);
    const artifacts = store.listArtifacts(thread.id);
    const ownEdit = v => v.by === 'you' && (!thread.spunFrom || v.ts >= thread.createdAt);
    if (!messages.some(visibleUserTurn) && !thread.notes?.text && !artifacts.some(a => a.versions.some(ownEdit))) continue;
    for(const entry of thread.mailFiles || []) {
      const file=entry.filing;
      if(!file || thread.spunFrom || redact(file.name)!==file.name || inspectText(file.name)) continue;
      const {id,hash,device,name,size,mailKey}=file;
      add('mail-file:'+id,'mail-attachment','system',name,entry.at,{
        attachments:[{id,hash,device,name,size,mailKey,fileId:thread.filed?.[id]?.fileId}]});
    }
    for (const artifact of artifacts) {
      const version = artifact.versions.at(-1);
      if (!version || (thread.spunFrom && version.ts < thread.createdAt)) continue;
      const name = redact(artifact.name);
      if (name !== artifact.name) continue;
      add('artifact:' + createHash('sha256').update(name).digest('hex'), 'artifact', 'system', name, version.ts, {
        name, version:version.v, versions:examples(thread,artifact), working:'/api/threads/' + thread.id + '/artifact?' + new URLSearchParams({name})
      });
    }
    let previousReply;
    const replies = new Map();
    for (const m of messages) {
      if (m.role === 'assistant') {
        const text = (m.parts || []).filter(p => p.type === 'text').map(p => p.text).join('\n\n');
        add(m.id, 'turn', 'assistant', text, m.ts);
        if (text) {
          previousReply = { id: m.id, author: 'assistant', text: redact(text).slice(-8000) };
          replies.set(m.id, previousReply);
        }
      } else if (visibleUserTurn(m)) {
        const author = m.event && !m.confirm ? 'system' : 'user';
        const reply = m.confirm?.mid ? replies.get(m.confirm.mid) : previousReply;
        const filingContext = m.files?.length ? messages.filter(turn => visibleUserTurn(turn) &&
          (turn.id === m.id || (turn.ts > m.ts && /ktesios|file (?:it|this|the)|abl[ae]gen|speichern/i.test(turn.text || ''))))
          .map(turn => redact(turn.text || '')).join('\n').slice(-4000) : '';
        const text = m.text || (m.files || []).map(file => 'Attached file: ' + file.name).join('\n');
        add(m.id, 'turn', author, text, m.ts, {
          ...((thread.repo || thread.talosPlan || thread.stack) && {codingThread:true}),
          ...(artifacts.length && {artifactThread:true,closed:thread.state === 'done'}),
          ...(m.files?.length && {filingContext,attachments:m.files.filter(f => f.id).map(f => ({
            id:f.id, name:redact(f.name), type:f.type, size:f.size, hash:f.hash, device:f.device,
            summary:f.summary ? redact(f.summary) : null, summaryStatus:f.summaryStatus,
            ...(f.location && {fileId:f.location.fileId, revision:f.location.revision})
          }))}),
          ...(author === 'user' && reply && { replyTo: reply }),
          ...(m.confirm && { confirmation: { answer: redact(m.confirm.answer), group: redact(m.confirm.group),
            line: redact(m.confirm.line), mid: m.confirm.mid || '' } })
        });
      }
    }
    if (thread.notes?.text) add('note', 'turn', 'user', thread.notes.text, thread.notes.ts);
    for (const a of artifacts) {
      if (!/\.(md|txt)$/i.test(a.name)) continue;
      const v = a.versions.filter(ownEdit).at(-1);
      if (v) add('edit:' + createHash('sha256').update(a.name).digest('hex'), 'turn', 'user',
        'Edited file ' + a.name + ', version ' + v.v + ':\n' + (store.readArtifactText(thread.id, a.name, v.v) || ''), v.ts);
    }
  }
  return records.sort((a,b) => a.ts - b.ts || a.id.localeCompare(b.id));
}

export async function publication() {
  await ensureExportRedaction();
  return { version: 1, records: committedRecords() };
}

export function registerEchoExport(app, isLocal) {
  app.get('/api/echo/export', async (req, res, next) => {
    if (!isLocal(req) || req.headers.origin || req.headers.forwarded || req.headers['x-forwarded-for']) return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    try { res.json(await publication()); } catch (error) { next(error); }
  });
}

export function observeSaves(config) {
  const atlas = process.env.ATLAS_URL || config.atlas?.url || config.vault?.atlasUrl || 'http://127.0.0.1:4700';
  if (atlas === 'off') return;
  let timer;
  let retry;
  const signal = () => {
    if (timer) return;
    timer = setTimeout(async () => {
      timer = null;
      try {
        const response = await fetch(new URL('/api/echo/dirty', atlas), { method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({source:'hestia'}), signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error(String(response.status));
        clearTimeout(retry);
        retry = null;
      } catch (error) {
        log('Echo change notification: ' + error.message);
        if (!retry) retry = setTimeout(() => { retry = null; signal(); }, 30_000).unref();
      }
    }, 250);
    timer.unref();
  };
  store.events.on('message', signal);
  store.events.on('artifacts', signal);
  const marker = t => String(t.mailFiles?.length || 0) + '/' + String(t.state === 'done') + JSON.stringify(t.filed || {}) + String(t.notes?.ts || '') + '/' + (t.card?.answer ? t.doneAt : '');
  const markers = new Map(store.listThreads().map(t => [t.id, marker(t)]));
  store.events.on('thread', t => {
    const next = marker(t);
    if ((markers.get(t.id) || '/') !== next) signal();
    markers.set(t.id, next);
  });
  store.events.on('thread-deleted', ({id}) => { markers.delete(id); signal(); });
  signal();
}
