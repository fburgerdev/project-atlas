import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createGmailAccess, gmailAccessRoute } from '../../atlas/gmail-access.mjs';
import { GOOGLE_TOKEN_URI } from '../../atlas/connections.mjs';
import { openStore } from '../lib/sync.mjs';
import { waitingService } from '../../athena/lib/waiting.mjs';
import { createEvidence } from '../../athena/lib/evidence.mjs';
import { hermesHeaders } from '../../athena/lib/hermes-headers.mjs';
import { hermesWaiting } from '../../athena/lib/hermes-waiting.mjs';
import { gtdOwner } from '../../athena/lib/gtd-owner.mjs';
import { treeStore } from '../../athena/lib/tree.mjs';

test('Hermes sync, Hestia delegation, Athena and mixed-provider progress under grant changes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-hermes-auth-'));
  // Node runs after hooks in registration order. Shut both servers down
  // before deleting their store, including on an assertion failure.
  const listeners = [];
  t.after(async () => {
    for (const listener of listeners.reverse()) {
      if (listener.listening) await new Promise(resolve => listener.close(resolve));
    }
    await fs.promises.rm(dir, {recursive:true, force:true, maxRetries:5, retryDelay:100});
  });
  const connections = path.join(dir, 'connections'), directory = path.join(dir, 'private');
  fs.mkdirSync(connections);
  const connect = refresh_token => fs.writeFileSync(path.join(connections, 'google.json'), JSON.stringify({
    type: 'google', client_id: 'fixture', client_secret: 'fixture', refresh_token,
  }));
  connect('first');
  const google = [];
  let hold;
  const access = createGmailAccess({ directory, connections, request: async (target, opts) => {
    if (target === GOOGLE_TOKEN_URI) return Response.json({ access_token: 'fixture' });
    const url = new URL(target), route = url.pathname.slice('/gmail/v1/users/me'.length);
    google.push([opts.method, route]);
    if (route === '/messages' && url.searchParams.get('q')?.includes('is:unread')) return Response.json({ messages: [{ id: 'm1' }, { id: 'delivery' }] });
    if (route === '/messages/delivery') return Response.json({ id: 'delivery', threadId: 'delivery-thread', internalDate: Date.now(),
      payload: { headers: [{ name: 'Subject', value: 'Design delivered' }], mimeType: 'text/plain',
        body: { data: Buffer.from('The final design is attached.').toString('base64') } } });
    if (route === '/messages/m1') {
      if (hold) await hold();
      return Response.json({ id: 'm1', threadId: 't1', internalDate: Date.now(), payload: {
        headers: [{ name: 'Subject', value: 'Login code: 123456' }],
        mimeType: 'text/plain', body: { data: Buffer.from('Login code: 123456').toString('base64') },
      } });
    }
    return Response.json({});
  } });
  const atlas = http.createServer((req, res) => gmailAccessRoute(access, req, res, req.url, atlas.address().port,
    async () => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks).toString(); },
    (r, status, body) => r.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))));
  atlas.listen(0, '127.0.0.1');
  await once(atlas, 'listening');
  listeners.push(atlas);
  const env = {
    ATLAS_MODEL_FILE:'', ANTHROPIC_API_KEY:'',
    PORT: '0', HOST: '127.0.0.1', HERMES_KEY: 'transport', HERMES_NO_SYNC: '1',
    HERMES_DATA: path.join(dir, 'data'), HERMES_BRAIN: dir, HERMES_OUTLOOK_CREDENTIAL_DIR: path.join(dir, 'outlook'),
    ATLAS_CONNECTIONS_DIR: connections, ATLAS_GMAIL_ACCESS_DIR: directory, ATLAS_URL: 'http://127.0.0.1:' + atlas.address().port,
  };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [k,v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  const account = access.status().accounts[0].account;
  const store = openStore(env.HERMES_DATA);
  const common = { replyNeeded: true, state: 'new', date: Date.now() };
  store.data.items = {
    legacy: { ...common, id: 'legacy', subject: 'Unattributed' },
    scoped: { ...common, id: 'scoped', subject: 'First mailbox', provider: 'gmail', account, messageId: 'm2' },
    'wa:w': { ...common, id: 'wa:w', source: 'whatsapp', subject: 'Chat', replyContext: 'professional' },
    'outlook-m-o': { ...common, id: 'outlook-m-o', provider: 'outlook', source: 'outlook', account: 'work' },
  };
  store.data.waiting = Object.values(store.data.items).map(i => ({ ...i, state: 'open' }));
  Object.assign(store.data.waiting.find(e=>e.id==='scoped'), {kind:'asked',ref:'sent-request',date:1,
    person:'Alex',waitingOn:'Final design',chaseBy:'15-03-2027',section:'Design'});
  store.save();
  const { server } = await import('../server.mjs');
  if (!server.listening) await once(server, 'listening');
  listeners.push(server);
  const ui = { 'x-hermes-ui': '1' };
  const transport = { 'x-hermes-key': 'transport' };
  const key = name => fs.readFileSync(path.join(directory, name + '.key'), 'utf8').trim();
  const delegated = { ...transport, authorization: 'Bearer ' + key('hestia'), 'x-atlas-account': account };
  const athena = { ...transport, 'x-atlas-athena': key('athena') };
  const get = (p, headers = transport, body) => fetch('http://127.0.0.1:' + server.address().port + p, {
    redirect: 'manual', headers, ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });
  const json = async (p, headers, body) => {
    const res = await get(p, headers, body); assert.equal(res.status, 200, p); return res.json();
  };
  const grant = (app, allowed) => access.setGrant({ account, app, action: app === 'hermes' ? 'inbox-sync' : 'read', allowed });
  assert.equal((await get('/api/inspector/catalog',{'x-forwarded-for':'192.0.2.1'})).status,403);
  const tree = '/api/inspector/data?parent=';
  const history = () => json('/api/inspector/exchanges',{});
  const initialHistory = await history();
  const conversations = await json(tree+'gmail',{});
  assert.ok(conversations.nodes.some(node=>node.title==='First mailbox'));
  assert.ok(!JSON.stringify(conversations).includes('Unattributed'));
  await json(tree+conversations.nodes[0].id,{});
  assert.deepEqual(await history(),initialHistory);
  assert.equal((await get('/settings/gmail')).headers.get('location'), env.ATLAS_URL + '/#connections/gmail?app=hermes');
  const feed = '/api/mail/changes?since=0';
  const routes = ['/api/mail/since?t=1', '/api/mail/message/m1', '/api/mail/thread/t1', '/api/mail/search?q=in:sent',
    '/api/mail/attachment/m1/0', '/api/mail/evidence?provider=gmail&messageId=m1&conversationId=t1'];
  assert.equal((await json(routes[1], delegated)).messageId, 'm1');
  const {rows} = await history();
  assert.ok(rows.some(row=>row.operation==='grant' && row.response.allowed?.value===true));
  assert.ok(rows.some(row=>row.operation==='broker' && row.request.action?.value==='read' && row.response.payload==='object'));
  assert.ok(!JSON.stringify(rows).includes('123456'));
  assert.deepEqual((await json(feed, delegated)).changes.map(c => c.item.id).sort(), ['outlook-m-o','scoped','wa:w']);
  const scoped = 'gmail-' + account + '-m1';
  for (const headers of [transport, { ...delegated, authorization: 'bad' }, { ...delegated, 'x-atlas-account': 'wrong' }]) {
    const before = google.length;
    for (const route of routes) assert.equal((await get(route, headers)).status, 403, route);
    assert.equal(google.length, before);
  }
  grant('hestia', false);
  const denied = await json(feed, delegated);
  assert.deepEqual(denied.changes.map(c => c.item.id).sort(), ['outlook-m-o','wa:w']);
  assert.deepEqual(denied.gmailRead, { allowed: false, account: null });
  assert.equal(denied.fetchedAt, 0);
  const split = await json(feed + '&gmailSince=0', delegated);
  assert.ok(split.fetchedAt > 0);
  assert.equal(split.gmailFetchedAt, 0);
  assert.deepEqual((await json('/api/mail/handoff', delegated)).map(i => i.id), ['wa:w']);
  assert.deepEqual((await json('/api/mail/waiting', delegated)).map(i => i.id).sort(), ['outlook-m-o','wa:w']);
  assert.equal((await get('/api/mail/waiting/scoped/done', delegated, {})).status, 403);
  assert.equal((await get('/api/mail/handoff/scoped/taken', delegated, {})).status, 403);
  assert.equal((await get('/api/mail/message/m1', { ...athena, ...delegated })).status, 403);
  for (const p of ['/api/state', '/api/text/' + scoped, '/api/code/' + scoped]) assert.equal((await get(p, delegated)).status, 403);
  assert.equal((await get('/api/sync', delegated, {})).status, 403);
  assert.equal((await get('/api/code/' + scoped + '/copied', delegated, {})).status, 403);
  assert.equal((await get('/api/ack', delegated, { ids: [scoped] })).status, 403);
  await t.test('Athena resolves a Waiting For row from exact Gmail evidence while Hestia is denied', async sub => {
    const hermes = 'http://127.0.0.1:' + server.address().port;
    const previousUrl = process.env.HERMES_URL;
    process.env.HERMES_URL = hermes;
    sub.after(() => { if (previousUrl === undefined) delete process.env.HERMES_URL; else process.env.HERMES_URL = previousUrl; });
    const service = waitingService({
      dir: path.join(dir, 'athena'), now: () => 1,
      note: async () => ({ text: '# Waiting on a person\n## Design\n| Alex | Final design | Friday |' }),
      changes: (since, gmailSince) => json('/api/mail/changes?' + new URLSearchParams({ since, gmailSince }), hermesHeaders(hermes)),
      ...createEvidence({ model: async (_, { rows, messages }) => {
        assert.deepEqual(messages.map(m => [m.provider, m.account, m.messageId, m.text]),
          [['gmail', account, 'delivery', 'The final design is attached.']]);
        return [{ rowId: rows[0].id, outcome: 'fulfilled', reason: 'Design delivered' }];
      } }),
    });
    await service.poll();
    const trees = treeStore(path.join(dir,'trees'));
    const models = [];
    let failReceipt = true, matches = 0;
    const pollHermes = hermesWaiting({trees,endpoint:hermes,now:()=>1,fetcher:(url,opts)=>{
      if (failReceipt && url.pathname.endsWith('/done')) {
        failReceipt = false;
        throw Error('Receipt interrupted');
      }
      return fetch(url,opts);
    },model:async (_,data)=>{
      if (data.candidates) {
        matches++;
        assert.deepEqual(data.candidates,[{id:'ask',title:'Ask Alex for final design'}]);
        return {id:'ask'};
      }
      models.push(data);
      assert.deepEqual(data.rows.map(row=>row.waitingOn),['Final design']);
      assert.deepEqual(data.messages.map(m=>[m.account,m.messageId,m.text]),[[account,'delivery','The final design is attached.']]);
      return [{rowId:data.rows[0].id,outcome:'fulfilled',reason:'Design delivered'}];
    }});
    const owner = gtdOwner({trees,pollHermes,boundary:async()=>'rev',changes:async cursor=>({cursor,records:[]}),
      importGraph:async()=>({nodes:[{id:'p',title:'Design',type:'project',parent:null},
        {id:'ask',type:'next-action',title:'Ask Alex for final design',parent:'p'},
        {id:'trigger',type:'waiting-for',title:'Design signoff',parent:'p',details:{trigger:'Final design'}}]})});
    await assert.rejects(owner.round(),/Receipt interrupted/);
    await owner.round();
    assert.equal(matches,1);
    assert.equal(trees.read('gtd').nodes.find(n=>n.id==='ask').state,'done');
    const wait = trees.read('gtd').nodes.find(n=>n.details?.person==='Alex');
    assert.equal(wait.parent,'p');
    assert.equal(wait.details.chaseBy,'15-03-2027');
    assert.ok(!(await json('/api/mail/waiting?account='+account,athena)).some(e=>e.id==='scoped'));
    await json('/api/sync', ui, {});
    await service.poll();
    await owner.round();
    await owner.round();
    assert.equal(models.length,1);
    assert.equal(trees.read('gtd').nodes.find(n=>n.id===wait.id).state,'resolved');
    assert.equal(trees.read('gtd').nodes.find(n=>n.id==='trigger').state,'waiting');
    assert.deepEqual((await service.work()).resolutions.map(r => r.waitingOn), ['Final design']);
    const exact = '/api/mail/evidence?' + new URLSearchParams({ provider: 'gmail', account, messageId: 'delivery', conversationId: 'delivery-thread' });
    const calls = google.length;
    for (const headers of [delegated, { ...delegated, ...hermesHeaders(hermes) }]) {
      assert.equal((await get(exact, headers)).status, 403);
    }
    assert.equal(google.length, calls);
  });
  assert.ok((await json('/api/state', ui)).open.some(i => i.id === scoped));
  assert.equal((await get('/api/code/' + scoped, transport)).status, 403);
  assert.equal((await json('/api/code/' + scoped, ui)).code, '123456');
  assert.deepEqual(await json('/api/ack', ui, { ids: [scoped] }), { done: [scoped], failed: [] });
  assert.ok((await json(feed, athena)).changes.some(c => c.item.id === scoped));
  assert.equal((await json(routes.at(-1) + '&account=' + account, athena)).messageId, 'm1');
  grant('hestia', true);
  const catchup = await json('/api/mail/changes?since=' + split.fetchedAt + '&gmailSince=0', delegated);
  assert.ok(catchup.changes.some(c => c.item.id === 'scoped'));
  let entered, release;
  const entry = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  hold = async () => { entered(); await wait; };
  const pending = get(routes[1], delegated);
  await entry;
  grant('hestia', false);
  assert.equal((await get('/api/code/' + scoped + '/copied', ui, {})).status, 200);
  grant('hestia', true);
  release();
  assert.equal((await pending).status, 403);
  assert.ok(google.some(([method, p]) => method === 'POST' && p.endsWith('/modify')));
  assert.ok(google.some(([method, p]) => method === 'POST' && p.endsWith('/trash')));
  grant('hermes', false);
  const beforeDeniedRead = await history();
  assert.equal((await get(tree + conversations.nodes[0].id,{})).status,503);
  assert.deepEqual(await history(),beforeDeniedRead);
  assert.equal((await get(routes[1], delegated)).status, 403);
  assert.ok(!(await json('/api/state', ui)).open.some(i => i.provider === 'gmail'));
  connect('replacement');
  const replacement = access.status().accounts[0].account;
  for (const [app, action] of [['hermes','inbox-sync'],['hestia','read']]) access.setGrant({ account: replacement, app, action, allowed: true });
  const replaced = await json(feed, { ...delegated, 'x-atlas-account': replacement });
  assert.ok(!replaced.changes.some(c => (c.item || c).provider === 'gmail'));
  assert.equal((await get(routes[1], delegated)).status, 403);
});
