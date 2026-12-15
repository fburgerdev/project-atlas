// The provider layer: runAgent reaches a provider by name, and the app's own tools,
// described without any SDK, become the Claude SDK's in-process servers unchanged.

import test from 'node:test';
import assert from 'node:assert/strict';
import { getProvider, providerNames, DEFAULT_PROVIDER } from '../server/providers/index.js';
import { toSdkServers } from '../server/providers/claude.js';
import { buildAppServer } from '../server/apptools.js';
import * as google from '../server/google.js';

test('Claude is the default provider, ChatGPT the second, and an unknown one is refused by name', () => {
  assert.equal(DEFAULT_PROVIDER, 'claude');
  assert.deepEqual(providerNames(), ['claude', 'codex']);
  const claude = getProvider();
  assert.equal(claude.name, 'claude');
  for (const fn of ['run', 'friendlyError', 'afterRun', 'limitFromError', 'modelFor']) assert.equal(typeof claude[fn], 'function', fn);
  assert.equal(claude.modelFor('opus'), 'opus');
  assert.throws(() => getProvider('nobody'), /Unknown AI provider "nobody"/);
});

test('the app\'s tools carry no SDK and turn into SDK servers with the same tools', async () => {
  const app = await buildAppServer({ spinOff: async () => 'started', showFile: async () => 'shown' });
  const mail = await google.buildGoogleServer({ saveAttachment: async () => ({}) });
  assert.equal(app.kind, 'app-tools');
  const toolNames = ['browser_navigate', 'browser_tabs', 'list_work', 'read_app_guide', 'review_work_mail', 'show_file', 'spin_off', 'work_questions'];
  assert.deepEqual(app.tools.map((t) => t.name).sort(), toolNames);
  assert.equal(await app.tools.find(t => t.name === 'spin_off').handler({ title: 't', task: 'x' }).then((r) => r.content[0].text), 'started');

  const sdk = await toSdkServers({ app, google: mail, other: { type: 'stdio', command: 'x' } });
  assert.deepEqual(Object.keys(sdk.app.instance._registeredTools).sort(), toolNames);
  assert.ok(Object.keys(sdk.google.instance._registeredTools).includes('gmail_download_attachment'));
  assert.deepEqual(sdk.other, { type: 'stdio', command: 'x' }, 'a server given in the SDK\'s own form passes through');
});

test('Codex sees the active guide through the catalog and loses access on cancellation',async t=>{
  const {toDynamicTools}=await import('../server/providers/codexthread.js');
  const {mkdtempSync,mkdirSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=mkdtempSync(join(tmpdir(),'hestia-guide-'));
  const previous=process.env.ATLAS_GUIDE_ROOT;
  t.after(()=>{
    if(previous===undefined) delete process.env.ATLAS_GUIDE_ROOT; else process.env.ATLAS_GUIDE_ROOT=previous;
    rmSync(dir,{recursive:true,force:true});
  });
  process.env.ATLAS_GUIDE_ROOT=dir;
  mkdirSync(join(dir,'athena','Agent'),{recursive:true});
  const stop=new AbortController();
  const app=await buildAppServer({signal:stop.signal});
  const {handlers,specs}=toDynamicTools({app});
  assert.deepEqual(specs[0].tools.map(t=>t.name),app.tools.map(t=>t.name));
  const read=handlers.get('app/read_app_guide');
  for(const guide of ['Ask about priorities','Keep existing ranks']) {
    writeFileSync(join(dir,'athena','Agent','AGENT.md'),guide);
    const result=await read({app:'athena'});
    assert.equal(JSON.parse(result.content[0].text).text,guide);
  }
  assert.ok((await read({app:'athena',root:'/'})).isError);
  assert.ok((await read({app:'../other'})).isError);
  stop.abort();
  assert.ok((await read({app:'athena'})).isError);
});

test('personal catalog queries the selected Athena and Chronos owners on separate ports',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {treeStore}=await import('../../athena/lib/tree.mjs');
  const {waitingServer}=await import('../../athena/lib/http.mjs');
  const gtd=await import('../server/gtd.js');
  const chronos=await import('../server/chronos.js');
  const dir=mkdtempSync(join(tmpdir(),'hestia-owner-'));
  t.after(async()=>{
    gtd.init({});
    await chronos.discover({chronos:false});
    rmSync(dir,{recursive:true,force:true});
  });
  const listen=async server=>{
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>server.close());
    return 'http://127.0.0.1:'+server.address().port;
  };
  const trees=treeStore(dir);
  trees.apply('gtd',{revision:0,op:'add',type:'next-action',title:'Review delivery'});
  const work=()=>({requests:[{question:'Is the delivery complete?'}]});
  const athena=await listen(waitingServer({work},trees));
  gtd.init({athena:{url:athena}});
  const calendar=await listen(createServer((req,res)=>{
    assert.equal(req.url,'/api/entries');
    res.end(JSON.stringify({entries:[{title:'Dinner',kind:'landscape',start:'2026-12-30',notes:'private'}]}));
  }));
  await chronos.discover({chronos:{url:calendar}});
  const {tools}=await buildAppServer({});
  const call=async(name,args={})=>{
    const result=await tools.find(tool=>tool.name===name).handler(args);
    assert.ok(!result.isError,name);
    return JSON.parse(result.content[0].text);
  };
  assert.equal((await call('list_work',{query:'delivery'})).items[0].title,'Review delivery');
  assert.equal((await call('work_questions'))[0].question,'Is the delivery complete?');
  const row=(await call('find_calendar_entries',{query:'2026'})).items[0];
  assert.equal(row.tentative,true);
  assert.equal(row.notes,undefined);
});
