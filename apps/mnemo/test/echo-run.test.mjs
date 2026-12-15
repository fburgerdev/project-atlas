import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { publishEcho, publishedEcho } from '../../atlas/echo-publish.mjs';
import { createEchoJob, renderDataHomeEcho } from '../lib/echo-run.mjs';
import { echoDiff } from '../../atlas/echo-diff.mjs';
import { createServer } from '../server.mjs';

test('Echo publishes app guides and their relative links under Agent',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'echo-guides-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const stage=path.join(dir,'stage');
  await fs.mkdir(stage);
  async function put(rel,content) {
    const file=path.join(dir,'apps',rel);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,content);
  }
  await put('hestia/AGENT.md','older workspace guide');
  await put('hestia/Agent/AGENT.md','[Artifacts](<Creating Artifacts/Writing.md>)');
  await put('hestia/Agent/Creating Artifacts/Writing.md','[Guide](../AGENT.md)');
  await put('hestia/Agent/Creating Artifacts/example.json','{}');
  await put('athena/trees/GTD/AGENT.md','Tree instructions');
  await put('lyra/AGENT.md','Legacy Lyra guide');
  await put('mnemo/Agent/AGENT.md','[Topic](../Core/Topic.md) and [Rules](Rules.md)');
  await put('mnemo/Agent/Rules.md','Mnemo rules');
  await put('mnemo/Core/Topic.md','[Rules](../Agent/Rules.md)');
  await renderDataHomeEcho(dir,stage);
  const read=rel=>fs.readFile(path.join(stage,rel),'utf8');
  assert.equal(await read('Agent/Hestia/AGENT.md'),'[Artifacts](Creating%20Artifacts/Writing.md)');
  assert.equal(await read('Agent/Hestia/Creating Artifacts/Writing.md'),'[Guide](../AGENT.md)');
  assert.equal(await read('Agent/Athena/Trees/GTD/AGENT.md'),'Tree instructions');
  assert.equal(await read('Agent/Lyra/AGENT.md'),'Legacy Lyra guide');
  assert.equal(await read('Agent/Mnemo/AGENT.md'),'[Topic](../../Knowledge/Topic.md) and [Rules](Rules.md)');
  assert.equal(await read('Knowledge/Topic.md'),'[Rules](../Agent/Mnemo/Rules.md)');
  assert.match(await read('README.md'),/\[Agent\]\(Agent\/\)/);
  for (const rel of ['Workspace/Guides','Workspace/AGENT.md','Agent/Hestia/Creating Artifacts/example.json'])
    await assert.rejects(read(rel),{code:'ENOENT'});
});

test('Atlas publishes a complete tree, retains history and skips identical trees', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'echo-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const remote = path.join(dir, 'snapshot.git');
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '--bare', '-b', 'main', remote);
  const cacheDir = path.join(dir, 'cache.git');
  const options = { remote, cacheDir, validate: async () => {} };
  await assert.rejects(publishedEcho(cacheDir), { statusCode: 503 });
  const render = name => output => fs.writeFile(path.join(output, name), 'fixture');
  const first = await publishEcho(render('old.md'), options);
  assert.deepEqual(await publishedEcho(cacheDir), { sha: first.sha, files: ['old.md'] });
  assert.equal((await publishedEcho(cacheDir, 'old.md')).text, 'fixture');
  for (const name of ['../foo.md', 'a:foo.md', '/foo.md', '.git/config.md', 'raw.dat']) {
    await assert.rejects(publishedEcho(cacheDir, name), { statusCode: 400 });
  }
  assert.deepEqual(await publishEcho(render('old.md'), options), { same: true, sha: first.sha });
  const second = await publishEcho(render('new.md'), options);
  assert.equal(git('--git-dir', remote, 'rev-parse', 'main^'), first.sha);
  assert.equal(git('--git-dir', remote, 'ls-tree', '--name-only', 'main'), 'new.md');
  await assert.rejects(publishEcho(async output => {
    await render('incomplete.md')(output);
    assert.deepEqual(await publishedEcho(cacheDir), { sha: second.sha, files: ['new.md'] });
    throw new Error('render failed');
  }, options), /render failed/);
  let checks = 0;
  await assert.rejects(publishEcho(render('private.md'), { remote, validate: async () => {
    if (++checks === 2) throw new Error('visibility changed');
  } }), /visibility changed/);
  assert.equal(git('--git-dir', remote, 'rev-parse', 'main'), second.sha);
  assert.deepEqual(await publishedEcho(cacheDir), { sha: second.sha, files: ['new.md'] });
  // Two coordinators can start with the same parent. The stale push must leave the winner intact.
  let winner;
  await assert.rejects(publishEcho(async output => {
    winner = await publishEcho(render('winner.md'), options);
    await render('stale.md')(output);
  }, options));
  assert.equal(git('--git-dir', remote, 'rev-parse', 'main'), winner.sha);
});

test('manual runs join startup, retry after failure and expose the last success', async () => {
  let attempts = 0;
  let time = 0;
  const job = createEchoJob({ now: () => time, publish: async () => {
    if (++attempts === 1) throw new Error('source unavailable');
    return { same: false, sha: 'abc' };
  } });
  job.start();
  try {
    const active = job.run();
    assert.equal(active, job.run());
    await assert.rejects(active, /source unavailable/);
    assert.equal(job.status.error, 'source unavailable');
    assert.equal((await job.run()).queued, true);
    time += 300_000;
    await job.run();
    job.setIntervalMinutes(5);
    assert.equal(job.status.intervalMinutes, 5);
    assert.equal(attempts, 2);
    assert.equal(job.status.sha, 'abc');
    assert.equal(job.status.error, null);
    assert.equal(job.status.running, false);
  } finally { job.stop(); }
});

test('batch clock survives restarts, retains concurrent saves and skips idle ticks', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'echo-batch-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'job.json');
  let time = 0, renders = 0, job;
  const wakes = [];
  const options = { stateFile, now: () => time, wake: sha => wakes.push(sha), publish: async () => {
    renders++;
    if (renders === 1) job.changed();
    return { sha: 'a', same: renders !== 1 };
  } };
  job = createEchoJob(options);
  await job.tick();
  assert.equal(job.status.queued, true);
  job = createEchoJob(options);
  assert.equal((await job.run()).queued, true);
  time = 119999;
  await job.tick();
  assert.equal(renders, 1);
  time++;
  await job.tick();
  time += 300000;
  assert.deepEqual(await job.tick(), { idle: true });
  time = 3600000;
  await job.tick();
  assert.equal(renders, 3);
  assert.deepEqual(wakes, ['a']);
  job.stop();
});

test('owner export yields stable attributed additions, edits and deletions between pinned revisions', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'echo-diff-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, 'apps/mnemo/Core'), { recursive: true });
  const cacheDir = path.join(dir, 'cache.git'), remote = path.join(dir, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const user = { id: 'm1', source: 'hestia', kind: 'turn', author: 'user', text: '[[original]]', threadId: 't1' };
  const assistant = { ...user, id: 'm2', author: 'assistant' };
  const answer = { ...user, id: 'm3', kind: 'clarification-answer', clarificationSource: 'athena', clarificationId: 'c1',
    choice:'keep', question:'Has the offer arrived?', text:'keep', ts:12345, project:'Office', title:'Offer' };
  const publish = records => publishEcho(output => renderDataHomeEcho(dir, output, async () => ({ records })),
    { cacheDir, remote, validate: async () => {} });
  const first = await publish([user, assistant]);
  const edited = { ...user, text: '[[edited]]' };
  const second = await publish([answer, edited]);
  assert.equal((await publish([edited, answer])).same, true);
  const knowledge = await echoDiff(cacheDir,{from:first.sha,to:second.sha,audience:'mnemo'});
  assert.deepEqual(knowledge.changes,[{op:'add',record:answer}]);
  // Neither editing an unrelated conversation nor renaming the answer's
  // thread changes the evidence that Mnemo uses.
  const renamed = await publish([{...answer,title:'Renamed'},{...user,text:'ordinary turn'}]);
  assert.deepEqual((await echoDiff(cacheDir,{from:second.sha,to:renamed.sha,audience:'mnemo'})).changes,[]);
  const changes = [];
  let cursor = 0;
  do {
    const page = await echoDiff(cacheDir, { from: first.sha, to: second.sha, cursor, limit: 1 });
    changes.push(...page.changes);
    cursor = page.nextCursor;
  } while (cursor !== null);
  assert.deepEqual(changes.sort((a,b) => a.record.id.localeCompare(b.record.id)), [
    { op: 'edit', record: edited }, { op: 'delete', record: assistant }, { op: 'add', record: answer }]);
  const initial = await echoDiff(cacheDir, { to: first.sha });
  assert.ok(initial.changes.some(c => c.record.id === 'm1' && c.op === 'add'));
  await assert.rejects(echoDiff(cacheDir, { from: second.sha, to: first.sha }), { statusCode: 409 });
  await assert.rejects(echoDiff(cacheDir, { from: 'HEAD' }), { statusCode: 400 });
});

test('Mnemo forwards only the viewer operations to Atlas without needing a vault', async t => {
  const upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.end(JSON.stringify({ url: req.url, method: req.method, body }));
  });
  async function listen(server) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    return 'http://127.0.0.1:' + server.address().port;
  }
  const atlasUrl = await listen(upstream);
  const base = await listen(createServer({ atlasUrl, vaultDir: 'unused' }));
  for (const [operation, method] of [['tree', 'GET'], ['file?path=a.md', 'GET'], ['status', 'GET'],
    ['update', 'POST'], ['settings', 'GET'], ['settings', 'PUT']]) {
    const url = '/api/echo/' + operation;
    const body = method === 'PUT' ? '{"intervalMinutes":5}' : undefined;
    const result = await fetch(base + url, { method, body });
    assert.deepEqual(await result.json(), { url, method, body: body || '' });
  }
  assert.equal((await fetch(base + '/api/echo/file', { method: 'PUT' })).status, 405);
});

test('deploy drain waits for a running publication and preserves retry after failure', async () => {
  let reject;
  const job = createEchoJob({publish:()=>new Promise((_,fail)=>{reject=fail;})});
  const run = job.tick();
  job.stop();
  let idle = false;
  const drained = job.drain().then(()=>{ idle = true; });
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(idle,false);
  reject(Error('offline'));
  await assert.rejects(run,/offline/);
  await drained;
  assert.equal(job.status.queued,true);
  assert.equal(job.status.running,false);
});

test('Echo preserves generated bytes even on a Windows-configured host', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'echo-eol-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5}));
  const remote = path.join(root,'remote.git'), cacheDir = path.join(root,'cache.git');
  const git = (...args) => execFileSync('git',args,{encoding:'utf8'});
  for (const dir of [remote,cacheDir]) git('init','--bare','-q',dir);
  git('-C',cacheDir,'config','core.autocrlf','true');
  const text = 'first\r\nsecond\r\n';
  const {sha} = await publishEcho(dir=>fs.writeFile(path.join(dir,'note.md'),text),{remote,cacheDir});
  assert.equal(git('-C',remote,'show',sha+':note.md'),text);
});

test('combined calendar expires by Berlin day or precise end, retaining ongoing tentative items',async()=>{
  const {assembleSnapshot}=await import('../lib/echo-layout.mjs');
  const projection={files:[],ownerRecords:[
    ['athena','past','2026-09-01','2026-09-02'],
    ['chronos','ongoing','2026-09-02','2026-09-03'],
    ['athena','future','2026-09-06','2026-09-07'],
    ['chronos','chase-x','2026-09-04','2026-09-05'],
    ['athena','ended','2026-09-01T21:00Z','2026-09-01T22:00Z']
  ].map(([source,id,start,end])=>({source,id,title:id,kind:'calendar-entry',eventKind:'tentative',start,end}))};
  await assembleSnapshot('/missing',projection,Date.parse('2026-09-01T22:00Z'));
  assert.deepEqual(projection.ownerRecords.map(row=>row.id),['ongoing','future']);
  assert.match(projection.files[0].content,/ongoing[\s\S]*tentative[\s\S]*future/);
});
