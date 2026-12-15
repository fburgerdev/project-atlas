import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { drainChild } from '../../atlas/transfer-lifecycle.mjs';
import { followEcho } from '../../echo-consumers.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'hermes-drain-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const dir = path.join(root,'data');
  mkdirSync(dir);
  const file = path.join(dir,'consumer.json');
  writeFileSync(file, JSON.stringify({started:0, revision:'old'}));
  return {dir, revision:() => JSON.parse(readFileSync(file,'utf8')).revision};
}

test('draining Hermes during a blocked Echo page exits with a receipt and keeps the previous revision', {timeout:15000}, async t => {
  const {dir,revision} = fixture(t);
  let page, echoReads = 0;
  const waiting = new Promise(resolve => { page = resolve; });
  const atlas = createServer((req,res) => {
    if (req.url === '/api/gmail-access') return res.end('{"accounts":[]}');
    if (req.url === '/api/echo/revision') {
      echoReads++;
      return res.end('{"revision":"new"}');
    }
    if (req.url.startsWith('/api/echo/diff?')) return page();
    res.writeHead(404).end();
  });
  await new Promise(resolve => atlas.listen(0,'127.0.0.1',resolve));
  const reservation = createServer().listen(0,'127.0.0.1');
  await once(reservation,'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const child = fork(new URL('../server.mjs',import.meta.url), [], {execArgv:[], env:{
    ...process.env, HOST:'127.0.0.1', PORT:String(port), HERMES_DATA:dir, HERMES_BRAIN:dir,
    HERMES_OUTLOOK_CREDENTIAL_DIR:path.join(dir,'..','credentials'), HERMES_NO_SYNC:'0',
    ATLAS_INSTANCE:'test', ATLAS_URL:'http://127.0.0.1:' + atlas.address().port,
    ATLAS_GMAIL_ACCESS_DIR:dir, ATLAS_CONNECTIONS_DIR:dir,
  }});
  t.after(() => {
    if (child.exitCode === null) child.kill();
    atlas.closeAllConnections();
    atlas.close();
  });
  await once(child,'message');
  assert.equal(echoReads,0);
  const updating = fetch('http://127.0.0.1:' + port + '/api/sync',{
    method:'POST', headers:{'X-Hermes-UI':'1','Content-Type':'application/json'}, body:'{}',
  }).catch(() => null);
  await waiting;
  await drainChild(child,5000);
  await updating;
  assert.equal(revision(),'old');
});

test('stop waits for an active Echo write without starting another or committing a partial page', async t => {
  const {dir,revision} = fixture(t);
  const old = process.env.ATLAS_URL;
  process.env.ATLAS_URL = 'http://127.0.0.1';
  t.after(() => { if (old === undefined) delete process.env.ATLAS_URL; else process.env.ATLAS_URL = old; });
  const changes = [1,2].map(id => ({op:'add', record:{source:'hestia', id}}));
  t.mock.method(globalThis,'fetch',async url => Response.json(url.pathname.endsWith('/revision')
    ? {revision:'new'} : {from:'old',to:'new',changes,nextCursor:null}));
  let release, started;
  const writing = new Promise(resolve => { started = resolve; });
  const block = new Promise(resolve => { release = resolve; });
  const applied = [];
  const review = followEcho('hermes',dir,async record => {
    started();
    await block;
    applied.push(record.id);
  });
  const run = review.run();
  const joined = review.run();
  assert.equal(run,joined);
  const interrupted = assert.rejects(run,{name:'AbortError'});
  await writing;
  let done = false;
  const drained = review.stop().then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done,false);
  release();
  await drained;
  await interrupted;
  assert.deepEqual(applied,[1]);
  assert.equal(revision(),'old');
});
