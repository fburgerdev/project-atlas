import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createOutlook } from '../lib/outlook.mjs';
import { openStore } from '../lib/sync.mjs';
import { buildIndex } from '../lib/brain.mjs';

function microsoft() {
  const calls = [];
  let fail = false, tokenPending = false, expired = false, accountId = "acct";
  async function request(url, options) {
    calls.push({url, options});
    const u = new URL(url);
    const ok = data => Response.json(data);
    if (u.pathname.endsWith('/devicecode')) return ok({ device_code:'private-device', user_code:'human',verification_uri:'https://microsoft.com/devicelogin', expires_in:900,interval:1 });
    if (u.pathname.endsWith('/token')) return tokenPending ? Response.json({error:'authorization_pending'},{status:400}) :
      ok({refresh_token:'private-refresh', access_token:'private-access',expires_in:3600});
    assert.equal(options.headers.Authorization,'Bearer private-access');
    assert.match(options.headers.Prefer,/ImmutableId/);
    if (u.pathname.endsWith('/me')) return ok({id:accountId,mail:'owner@example.org'});
    if (url.includes('denied')) return new Response(null,{status:403});
    if (u.pathname.endsWith('/inbox/messages')) return ok({value:[]});
    if (u.pathname.endsWith('/delta')) {
      const cursor = u.searchParams.get('cursor');
      if (expired && cursor === 'end') return new Response(null,{status:410});
      if (cursor === 'next' && fail) return new Response(null,{status:503});
      return ok(cursor === 'next' || cursor === 'end' ? {value:[],'@odata.deltaLink':u.origin+u.pathname+'?cursor=end'} :
        {value:[{id:'raw/id',isRead:false}],'@odata.nextLink':u.origin+u.pathname+'?cursor=next'});
    }
    if (u.pathname.endsWith('/attachments')) return ok({value:[{id:'a', name:'receipt.pdf',contentType:'application/pdf',size:80}]});
    if (u.pathname.endsWith('/messages/raw%2Fid')) return ok({id:'raw/id',conversationId:'conv',subject:'Invoice',receivedDateTime:new Date().toISOString(),
      from:{emailAddress:{address:'sender@example.org'}},body:{content:'exact body'},hasAttachments:true});
    throw new Error('Unexpected mocked route '+u.pathname);
  }
  return {request,calls,fail(value){fail=value;},pending(value){tokenPending=value;},expire(value){expired=value;},identity(value){accountId=value;}};
}
function directory(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'hermes-outlook-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true})); return dir;
}
test('consent, two delegated Inboxes, interrupted page, restart and original identity',async t=>{
  const dir=directory(t), ms=microsoft();
  let time=Date.now();
  function restart() {
    const store=openStore(dir);
    return {store,o:createOutlook({dir,store,clientId:'registration',request:ms.request,now:()=>time})};
  }
  let {store,o}=restart();
  assert.equal((await o.start('work')).code,'human');
  assert.match(ms.calls[0].options.body.get('scope'),/Mail.Read.Shared/);
  ms.pending(true);
  assert.equal((await o.finish()).pending,true);
  ms.pending(false); time+=2000;
  await o.finish();
  await assert.rejects(o.add('denied@example.org'),/denied/);
  await o.add('one@example.org'); await o.add('two@example.org');
  const deps={brain:buildIndex({files:{}}),ai:async()=>({category:'project',project:'Invoices',summary:'Invoice arrived'})};
  ms.fail(true); await o.sync(deps);
  assert.equal(o.status().mailboxes.length,3);
  assert.ok(o.status().mailboxes.every(b=>b.error.includes('503')));
  const items=store.changesSince(0).changes.map(c=>c.item);
  assert.equal(new Set(items.map(i=>i.id)).size,3);
  assert.equal(new Set(items.map(i=>i.conversationId)).size,3);
  assert.ok(items.every(i=>i.provider==='outlook' && i.sortedBy==='ai' && i.attachments[0].name==='receipt.pdf'));
  ({store,o}=restart()); ms.fail(false); await o.sync(deps);
  assert.ok(o.status().mailboxes.every(b=>!b.error));
  assert.equal(store.changesSince(0).changes.length,3);
  assert.equal((await o.original(items[1].messageIds[0])).text,'exact body');
  ms.expire(true); await o.sync(deps);
  assert.ok(o.status().mailboxes.every(b=>b.error.includes('410')));
  ({store,o}=restart()); ms.expire(false); await o.sync(deps);
  assert.equal(store.changesSince(0).changes.length,3);
  ms.identity('different'); await o.start('work');
  await assert.rejects(o.finish(),/Disconnect the current/);
  assert.equal((await o.original(items[0].id)).scope.account,'acct');
  await o.remove(items[1].mailboxName);
  await assert.rejects(o.original(items[1].id),/disconnected/);
  assert.ok(!readFileSync(path.join(dir,'items.json'),'utf8').includes('private-'));
  await o.remove(); await o.start('personal');
  assert.doesNotMatch(ms.calls.at(-1).options.body.get('scope'),/Shared/);
  await o.finish(); await assert.rejects(o.add('one@example.org'),/work or school/);
});

test('Hermes HTTP settings, sync, feed, exact evidence, detail and local acknowledgement',async t=>{
  const dir=directory(t), ms=microsoft(), httpFetch=globalThis.fetch;
  Object.assign(process.env,{PORT:'0',HOST:'127.0.0.1',HERMES_DATA:dir,HERMES_BRAIN:dir,ATLAS_CONNECTIONS_DIR:dir,HERMES_NO_SYNC:'1',HERMES_MICROSOFT_CLIENT_ID:'registration',HERMES_KEY:'test-key'});
  t.mock.method(globalThis,'fetch',ms.request);
  const {server}=await import('../server.mjs');
  if (!server.listening) await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const call=(route,data)=>httpFetch(base+route,{method:data?'POST':'GET',headers:{'Content-Type':'application/json','x-hermes-key':'test-key'},body:data && JSON.stringify(data)});
  assert.match(await (await call('/')).text(),/Outlook settings/);
  assert.equal((await call('/api/outlook/connect',{kind:'work'})).status,200);
  assert.equal((await call('/api/outlook/finish',{})).status,200);
  await call('/api/outlook/add',{mailbox:'shared@example.org'});
  await call('/api/sync',{});
  const feed=await (await call('/api/mail/changes?since=0')).json();
  const i=feed.changes.map(c=>c.item).find(i=>i.mailboxName==='shared@example.org');
  assert.equal(i.category,'invoice');
  const q=new URLSearchParams({provider:i.provider,messageId:i.id,conversationId:i.conversationId,mailbox:i.mailbox});
  assert.equal((await (await call('/api/mail/evidence?'+q)).json()).text,'exact body');
  q.set('mailbox','me'); assert.equal((await call('/api/mail/evidence?'+q)).status,404);
  assert.equal((await (await call('/api/text/'+i.id)).json()).text,'exact body');
  assert.deepEqual(await (await call('/api/ack',{ids:[i.id]})).json(),{done:[i.id],failed:[]});
  await call('/api/outlook/disconnect',{});
  ms.identity('second-account');
  await call('/api/outlook/connect',{kind:'work'}); await call('/api/outlook/finish',{});
  await call('/api/outlook/add',{mailbox:i.mailboxName}); await call('/api/sync',{});
  const updates = await (await call('/api/mail/changes?since='+feed.fetchedAt)).json();
  const second = updates.changes.find(c=>c.item?.account==='second-account' && c.item.mailboxName===i.mailboxName).item;
  assert.notEqual(i.mailbox,second.mailbox);
  assert.notEqual(i.conversationId,second.conversationId);
  assert.notEqual(i.id,second.id);
  const callsBefore = ms.calls.length;
  q.set('mailbox',i.mailbox);
  assert.equal((await call('/api/mail/evidence?'+q)).status,404);
  q.set('messageId',second.id); q.set('conversationId',second.conversationId);
  assert.equal((await call('/api/mail/evidence?'+q)).status,404);
  assert.equal(ms.calls.length,callsBefore,'foreign account and mailbox IDs are rejected before contacting Microsoft');
  q.set('mailbox',second.mailbox);
  const evidence = await (await call('/api/mail/evidence?'+q)).json();
  assert.equal(evidence.messageId,second.id);
  assert.equal(evidence.conversationId,second.conversationId);
  assert.equal(evidence.mailbox,second.mailbox);
  assert.equal(evidence.provider,'outlook');
  assert.equal(evidence.attachments[0].name,'receipt.pdf');
  assert.ok(ms.calls.every(c=>!c.options.method || c.url.startsWith('https://login.microsoftonline.com/')));
});
