import test from 'node:test';
import assert from 'node:assert/strict';
import { assertOperationCoverage } from '../../../packages/lib-ui/inspector-coverage.mjs';
import { catalog, match } from '../inspector.mjs';
import { inspectorRead, observe, outgoing } from '../inspector.mjs';
import { aiSort } from '../lib/ai.mjs';
import { createInspector } from '../../../packages/lib-ui/inspector-server.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('inspection suppression stays inside one async task and provider previews survive restart',async t=>{
  const directory = await mkdtemp(path.join(tmpdir(),'hermes-journal-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const journal = createInspector({catalog,directory});
  observe(journal);
  t.after(()=>observe(null));
  let release;
  const gate = new Promise(resolve=>{release=resolve;});
  const read = inspectorRead(async ()=>{
    await gate;
    return outgoing('accounts',async ()=>({accounts:['private-mailbox']}));
  });
  try {
    await outgoing('classify',async ()=>({content:[{text:'private-output'}]}),{messages:[{content:'private-input'}]});
    await outgoing('wa-group',async ()=>({participants:['private-person']}),{group:'private-chat'});
  } finally { release(); }
  assert.deepEqual(await read,{accounts:['private-mailbox']});
  const rows = await createInspector({catalog,directory}).exchanges();
  assert.deepEqual(rows.map(row=>row.operation),['wa-group','classify']);
  assert.deepEqual(rows[0].response.participants,{items:1});
  assert.deepEqual(rows[1].request.messages,{items:1});
  assert.deepEqual(rows[1].response.content,{items:1});
  assert.ok(!JSON.stringify(rows).includes('private-'));
});

test('CLI classification records the selected provider without correspondence or model output', async t => {
  const directory = await mkdtemp(path.join(tmpdir(),'hermes-journal-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const journal = createInspector({catalog,directory});
  observe(journal);
  t.after(() => observe(null));
  const model = async () => JSON.stringify({
    category:'personal', project:'', important:true, replyContext:'personal',
    replyNeeded:true, summary:'private-summary', reason:'private-reason', answers:[], deadline:'',
  });
  for (const provider of ['claude','codex']) {
    const item = await aiSort({text:'private-message'},{provider,model});
    assert.equal(item.replyNeeded,false);
  }
  const rows = await journal.exchanges();
  assert.deepEqual(rows.map(row => row.operation), ['classify-codex','classify-claude']);
  assert.ok(!JSON.stringify(rows).includes('private-'));
});

test('all handler and client operations connect their map locations', () => {
  const inventory = [];
  function add(from,to,method,routes) {
    for (const route of routes.split(' ')) inventory.push({from,to,method,route});
  }
  add('chronos','hermes','GET','/api/hierarchy');
  add('operator','hermes','POST','/api/hierarchy/cleanup');
  add('atlas','hermes','GET','/api/health');
  add('operator','hermes','GET','/settings/gmail');
  add('operator','hermes','GET','/api/state /api/code/:id /api/text/:id /api/outlook/status');
  add('operator','hermes','POST','/api/ack /api/sync /api/whatsapp/link /api/outlook/connect /api/outlook/finish /api/outlook/add /api/outlook/remove /api/outlook/disconnect /api/code/:id/copied');
  add('hestia','hermes','GET','/api/mail/contact-review /api/mail/changes /api/mail/evidence /api/mail/since /api/mail/search /api/mail/handoff /api/mail/waiting /api/mail/whatsapp/since /api/mail/whatsapp/message /api/mail/thread/:id /api/mail/message/:id /api/mail/attachment/:id/:part /api/text/:id');
  add('hestia','hermes','POST','/api/mail/contact-review /api/mail/handoff/:id/taken /api/mail/waiting/:id/done');
  add('athena','hermes','GET','/api/mail/changes /api/mail/evidence /api/mail/waiting');
  add('athena','hermes','POST','/api/mail/waiting/:id/done');
  add('hermes','atlas','GET','/api/gmail-access');
  add('hermes','atlas','POST','/api/gmail-access/check /api/gmail-access/request');
  add('hermes','microsoft','POST','/:tenant/oauth2/v2.0/devicecode /:tenant/oauth2/v2.0/token');
  add('hermes','microsoft','GET','/v1.0/me /v1.0/:mailbox/mailFolders/inbox /v1.0/:mailbox/mailFolders/inbox/messages /v1.0/:mailbox/mailFolders/:folder/messages/delta /v1.0/:mailbox/messages/:id /v1.0/:mailbox/messages/:id/attachments');
  add('hermes','anthropic','POST','/v1/messages');
  add('hermes','codex','CALL','runModel');
  add('hermes','claude','CALL','runModel');
  add('hermes','github','GET','/repos/fburgerdev/project-atlas/contents/packages/lib-ui/tokens.css');
  add('hermes','whatsapp','CALL','makeWASocket fetchLatestBaileysVersion groupMetadata');
  add('whatsapp','hermes','CALL','messages.upsert');
  assertOperationCoverage(catalog,inventory);
  for (const op of catalog.operations.filter(o=>o.to==='hermes' && o.method!=='CALL')) {
    const headers = op.from==='athena' ? {'x-atlas-athena':'key'} : op.from==='hestia' ? {authorization:'test'} : {};
    assert.equal(match(op.method,op.route.replace(/:[a-z]+/g,'sample'),headers),op.id);
  }
});
