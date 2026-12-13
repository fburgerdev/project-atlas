import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('Hermes and Hestia preserve personal chats but open a draft only for the current work request', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-privacy-'));
  const env = {
    APP_AI_DATA: path.join(root, 'hestia'), APP_AI_FAKE: '1',
    HERMES_DATA: path.join(root, 'hermes'), HERMES_BRAIN: root, HERMES_NO_SYNC: '1',
    HERMES_OUTLOOK_CREDENTIAL_DIR: path.join(root, 'outlook'), HERMES_KEY: 'test-transport',
    HOST: '127.0.0.1', PORT: '0', ATLAS_URL: 'http://127.0.0.1:1',
    ATLAS_CONNECTIONS_DIR: path.join(root, 'connections'), ATLAS_GMAIL_ACCESS_DIR: path.join(root, 'gmail'),
  };
  Object.assign(process.env, env);
  await fs.mkdir(env.APP_AI_DATA);
  const { openStore, sortChats } = await import('../../hermes/lib/sync.mjs');
  const { openChats, addMessage } = await import('../../hermes/lib/chats.mjs');
  const publisher = openStore(env.HERMES_DATA);
  const chats = openChats(env.HERMES_DATA);
  const now = Date.now();
  let date = now - 120_000;
  async function arrive(chat, id, text, replyContext, category = 'reply') {
    addMessage(publisher, chats, { chat, id, text, date: date++, from: chat, fromMe: false, mentionsMe: true });
    const ai = async () => ({ category, replyContext, replyNeeded: true, important: true, project: 'Pilot', summary: text });
    await sortChats(publisher, chats, { now, ai, brain: {} });
  }
  await arrive('Family','a','Private dinner?', 'professional', 'personal');
  await arrive('Team','b','Can you come?', 'uncertain');
  await arrive('Colleague','c','Private weekend?', 'personal');
  await arrive('Colleague','d','Review the project budget?', 'professional', 'project');
  await arrive('Neighbour','e','Review a document?', 'professional');
  await arrive('Neighbour','f','Private request?', 'personal');
  const legacy = { source:'whatsapp', id:'wa:legacy', chat:'Legacy', date, state:'new', replyNeeded:true };
  publisher.data.items[legacy.id] = legacy;
  publisher.save();

  const { server } = await import('../../hermes/server.mjs');
  if (!server.listening) await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, {recursive:true, force:true, maxRetries:5});
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const { loadConfig } = await import('../server/config.js');
  const config = loadConfig();
  const hermes = await import('../server/hermes.js');
  hermes.initHermes({ mail:'hermes', hermes:{ url } });
  const store = await import('../server/store.js');
  const { pollFeed, pollOnce } = await import('../server/handoff.js');
  const runner = await import('../server/runner.js');
  runner.initRunner(config);
  (await import('../server/gate.js')).lockFor('update');

  const scope = {};
  const legacyList = await hermes.handoff(scope);
  assert.deepEqual(legacyList.map(item => item.id), ['wa:c']);
  assert.doesNotMatch(legacyList[0].text, /Private/);
  assert.deepEqual(await pollOnce({list:async()=>[legacy], taken:async()=>assert.fail()}), []);
  const opened = await pollFeed({ scope, now });
  assert.equal(opened.length, 1);
  const prompt = store.readMessages(opened[0])[0].text;
  assert.match(prompt, /Review the project budget/);
  assert.doesNotMatch(prompt, /Private/);
  // A deleted thread must not cause another draft. Old pending WhatsApp jobs
  // have no positive context classification and cannot revive on restart.
  const file = path.join(env.APP_AI_DATA, 'hermes-inbox-other.json');
  const checkpoint = JSON.parse(await fs.readFile(file));
  assert.ok(store.deleteThread(opened[0]));
  checkpoint.pending[legacy.id] = { item: legacy, key: 'stale' };
  await fs.writeFile(file, JSON.stringify(checkpoint));
  store.loadThreads();
  const replay = () => pollFeed({scope, text:async()=>assert.fail('unexpected WhatsApp read')});
  assert.deepEqual(await replay(), []);
  assert.deepEqual(JSON.parse(await fs.readFile(file)).pending, {});
  const history = await hermes.whatsappSince(now - 3600_000);
  assert.equal(history.chats.flatMap(chat => chat.messages).length, 6);
  assert.match(JSON.stringify(history), /Private dinner/);
  // Replay an old work version after the chat has switched to personal.
  const batch = await hermes.inboxChanges(0, scope);
  const changes = batch.changes.filter(({item}) => item.replyNeeded);
  assert.ok(changes.some(({item}) => item.id === 'wa:e'));
  assert.deepEqual(await pollFeed({ scope, fetchChanges: async () => ({ ...batch, changes }) }), []);
  assert.equal(store.listThreads().length, 0);
});

test('independent card generation requires positive outreach classification before queueing', async () => {
  const { validCard } = await import('../server/cards.js');
  for (const type of ['opportunity', 'chase', 'proposal', 'prep']) {
    const internal = type === 'proposal' || type === 'prep';
    const make = replyContext => ({ type, replyContext, title: 'Update', key: 'example',
      channel: internal ? 'thread' : 'message', text: 'Example' });
    for (const context of [undefined, 'uncertain', 'personal', internal ? 'professional' : 'internal']) {
      assert.equal(validCard(make(context)), false);
    }
    assert.ok(validCard(make(internal ? 'internal' : 'professional')));
  }
});
