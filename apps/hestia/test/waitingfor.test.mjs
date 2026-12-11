import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('polling preserves questions on owner outage and leaves resolutions to Athena', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hestia-waiting-'));
  process.env.APP_AI_DATA = root;
  const { loadConfig } = await import('../server/config.js');
  const { refreshQuestions } = await import('../server/athena.js');
  const { listThreads } = await import('../server/store.js');
  loadConfig();
  let outage = false;
  const calls = [];
  const server = http.createServer((req,res) => {
    calls.push([req.method,req.url]);
    if (outage) return res.writeHead(503).end();
    res.end(JSON.stringify({ requests: [{ id:'r', question:'Arrived?' }], resolutions:[{id:'owner-only'}] }));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => { server.close(); fs.rmSync(root,{recursive:true,force:true}); });
  const config = {athena:{url:'http://127.0.0.1:' + server.address().port}};
  await refreshQuestions(config);
  outage = true;
  await assert.rejects(refreshQuestions(config), /503/);
  assert.deepEqual(listThreads().map(t => t.card.id), ['r']);
  assert.deepEqual(calls, Array(2).fill(['GET','/api/waiting/work']));
});
