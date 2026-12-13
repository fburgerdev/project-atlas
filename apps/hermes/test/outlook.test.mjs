import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync, readdirSync, statSync } from 'node:fs';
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
    assert.equal(options.redirect,'error');
    const u = new URL(url);
    const ok = data => Response.json(data);
    if (u.pathname.endsWith('/devicecode')) return ok({ device_code:'private-device', user_code:'human',verification_uri:'https://microsoft.com/devicelogin', expires_in:900,interval:1 });
    if (u.pathname.endsWith('/token')) return tokenPending ? Response.json({error:'authorization_pending'},{status:400}) :
      ok({refresh_token:'private-refresh', access_token:'private-access',expires_in:3600});
    assert.equal(options.headers.Authorization,'Bearer private-access');
    assert.match(options.headers.Prefer,/ImmutableId/);
    if (u.pathname.endsWith('/me')) return ok({id:accountId,mail:'owner@example.org'});
    if (url.includes('denied')) return new Response(null,{status:403});
    if (u.pathname.endsWith('/mailFolders/inbox')) return ok({id:'inbox-id'});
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
  const dir=directory(t), credentialDir=directory(t), ms=microsoft();
  assert.throws(()=>createOutlook({dir, credentialDir:path.join(dir,'private'), store:openStore(dir)}),/outside the Atlas data home/);
  let time=Date.now();
  function restart() {
    const store=openStore(dir);
    return {store,o:createOutlook({dir,credentialDir,store,clientId:'registration',request:ms.request,now:()=>time})};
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
  assert.deepEqual(readdirSync(dir),['items.json']);
  assert.doesNotMatch(readFileSync(path.join(dir,'items.json'),'utf8'),/private-(access|refresh|device)|cursor=/);
  const local = path.join(credentialDir,readdirSync(credentialDir)[0]);
  const privateFile = path.join(local,readdirSync(local)[0]);
  if (process.platform === 'win32') {
    assert.equal(path.extname(privateFile), '.dpapi');
    assert.ok(!readFileSync(privateFile).includes(Buffer.from('private-refresh')));
  } else {
    assert.equal(statSync(local).mode & 0o777, 0o700);
    assert.equal(statSync(privateFile).mode & 0o777, 0o600);
  }
  await o.remove(); await o.start('personal');
  assert.doesNotMatch(ms.calls.at(-1).options.body.get('scope'),/Shared/);
  await o.finish(); await assert.rejects(o.add('one@example.org'),/work or school/);
});

test('a later empty delta retries only pending classification in the same mailbox', async t => {
  const dir=directory(t), ms=microsoft(), store=openStore(dir);
  const o=createOutlook({dir, credentialDir:directory(t), store, clientId:'test', request:ms.request});
  await o.start('work'); await o.finish();
  const deps={brain:buildIndex({}),ready:()=>false,ai:async()=>({category:'project',replyContext:'professional',replyNeeded:true})};
  await o.sync(deps);
  const [id] = Object.keys(store.data.items);
  assert.equal(store.data.items[id].classificationPending,true);
  assert.equal(store.data.items[id].replyNeeded,false);
  const cursor=store.changesSince(0).fetchedAt;
  await o.sync({...deps,ready:()=>true});
  assert.equal(store.data.items[id].replyNeeded,true);
  assert.equal(store.data.items[id].classificationPending,undefined);
  assert.equal(store.changesSince(cursor).changes.length,1);
});

test('Graph paging stays within the signed-in mailbox, folder and attachment collection', async t => {
  const dir = directory(t), ms = microsoft();
  const store = openStore(dir);
  const graph = 'https://graph.microsoft.com/v1.0';
  let deltaNext, attachmentNext;
  const seen = [];
  const request = async (url, options) => {
    seen.push(url);
    const response = await ms.request(url, options);
    if (deltaNext && url.includes('/messages/delta')) return Response.json({value:[], '@odata.nextLink':deltaNext});
    if (attachmentNext && url.includes('/attachments')) return Response.json({value:[], '@odata.nextLink':attachmentNext});
    return response;
  };
  const o = createOutlook({dir, credentialDir:directory(t), store, clientId:'test', request});
  await o.start('work'); await o.finish(); await o.sync({brain:buildIndex({files:{}})});
  const [id] = Object.keys(store.data.items);
  for (const next of [graph+'/users/other/mailFolders/inbox/messages/delta', graph+'/me/mailFolders/sentitems/messages/delta',
    'https://example.org/v1.0/me/mailFolders/inbox/messages/delta']) {
    deltaNext = next;
    await o.sync({brain:buildIndex({files:{}})});
    assert.match(o.status().mailboxes[0].error,/Invalid Microsoft Graph URL|did not match/);
    assert.ok(!seen.includes(next));
  }
  attachmentNext = graph+'/me/messages/other/attachments?$skip=4';
  await assert.rejects(o.original(id),/did not match/);
  assert.ok(!seen.includes(attachmentNext));
});

test('Hermes HTTP settings, sync, feed, exact evidence, detail and local acknowledgement',async t=>{
  const dir=directory(t), ms=microsoft(), httpFetch=globalThis.fetch;
  Object.assign(process.env,{PORT:'0',HOST:'127.0.0.1',HERMES_DATA:dir,HERMES_BRAIN:dir,ATLAS_CONNECTIONS_DIR:dir,HERMES_NO_SYNC:'1',HERMES_MICROSOFT_CLIENT_ID:'registration',HERMES_KEY:'test-key'});
  process.env.HERMES_OUTLOOK_CREDENTIAL_DIR=directory(t);
  t.mock.method(globalThis,'fetch',ms.request);
  const {server}=await import('../server.mjs');
  if (!server.listening) await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const call=(route,data)=>httpFetch(base+route,{method:data?'POST':'GET',headers:{'Content-Type':'application/json',...(route.startsWith('/api/mail/') ? {'x-hermes-key':'test-key'} : {'x-hermes-ui':'1'})},body:data && JSON.stringify(data)});
  for (const route of ["/","/?view=app","/index.html"]) {
    const page = await (await call(route)).text();
    assert.match(page, /Outlook settings/);
    assert.ok(page.includes('<script defer src="/packages/lib-ui/view-switch.js"></script>'));
  }
  assert.match(await (await call('/inspector')).text(), /id="inspector"/);
  assert.match(await (await call('/index.html')).text(),/Outlook settings/);
  assert.equal((await call('/api/outlook/connect',{kind:'work'})).status,200);
  assert.equal((await call('/api/outlook/finish',{})).status,200);
  await call('/api/outlook/add',{mailbox:'shared@example.org'});
  await call('/api/sync',{});
  const {rows} = await (await call('/api/inspector/exchanges')).json();
  assert.ok(rows.some(row=>row.operation==='oauth-code' && row.request.scope==='text'));
  assert.ok(rows.some(row=>row.operation==='delta' && Number.isInteger(row.response.value?.items)));
  assert.ok(!JSON.stringify(rows).includes('shared@example.org'));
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
