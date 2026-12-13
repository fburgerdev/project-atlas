import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { collectInstances, inspectService, serviceUrl, withWorkers } from '../running.mjs';

test('each install keeps its device identity and peer loopback stays on its owner', async () => {
  const installs = ['here', 'pi', 'offline'].map(device => ({ device, url: 'http://127.0.0.1:1234' }));
  const rows = await collectInstances({
    registry: { apps: [{ id: 'editor', name: 'Editor', installs }, { id: 'native', installs: [{ device: 'pi', desktop: true }] }] },
    here: 'here', peers: ['pi', 'offline'], services: {},
    request: async id => {
      if (id === 'offline') throw Error('unreachable');
      return { 'editor@pi': { status: 'running' }, 'native@pi': { status: 'stopped' } };
    },
    inspectLocal: () => ({ status: 'running', up: true, preview: true }),
    inspect: url => { assert.equal(url, null); return {}; },
  });
  assert.deepEqual(rows.map(row => [row.key, row.status]), [
    ['editor@here', 'running'], ['editor@pi', 'running'], ['editor@offline', 'unverified'], ['native@pi', 'stopped'],
  ]);
  assert.equal(rows[0].previewUrl, 'http://127.0.0.1:1234/');
  assert.ok(rows.slice(1).every(row => !row.openUrl && !row.previewUrl && Date.parse(row.checkedAt)));
  assert.ok(rows[3].native);
});

test('a peer-only installation remains visible as unverified when its owner goes offline', async () => {
  const options = { registry: { apps: [] }, here: 'laptop', peers: ['pi'], services: {}, remembered: new Map(),
    request: async () => ({ 'reader@pi': { appId: 'reader', name: 'Reader', native: true, status: 'running' } }) };
  const [active] = await collectInstances(options);
  assert.equal(active.status, 'running');
  assert.equal(active.openUrl, null);
  const [offline] = await collectInstances({ ...options, request: async () => { throw Error('offline'); } });
  assert.equal(offline.status, 'unverified');
  assert.equal(offline.key, active.key);
});

test('blocked HTML and redirects answer the probe without offering an embed', async t => {
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') res.writeHead(302, { Location: '/' });
    else res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': "frame-ancestors 'none'" });
    res.end();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  for (const route of ['/', '/redirect']) {
    assert.deepEqual(await inspectService('http://127.0.0.1:' + server.address().port + route), { up: true, preview: false });
  }
  for (const value of ['http://127.1', 'http://[::1]', 'http://x.localhost.', 'javascript:alert(1)', 'http://user@pi'])
    assert.equal(serviceUrl(value, true), null);
});

test('a failed proxy is not a running app and a current peer route wins over stale registry data', async t => {
  const server = http.createServer((req,res) => res.writeHead(502).end()).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  assert.deepEqual(await inspectService('http://127.0.0.1:'+server.address().port),{});
  const [row] = await collectInstances({
    registry:{apps:[{id:'athena',installs:[{device:'hub',url:'https://old.invalid/'}]}]},
    here:'laptop',peers:['hub'],services:{hub:{athena:'https://hub.example/athena/'}},
    request:async()=>({}),inspect:async()=>({up:true}),
  });
  assert.equal(row.openUrl,'https://hub.example/athena/');
});

test('a transferred worker missing from installs reports the running checkout on either device', async () => {
  const registry = { apps: [{id:'dot',path:'apps/hestia',installs:[{device:'laptop'}]}, {id:'dio',path:'apps/dio'}] };
  const updated = withWorkers(registry,'hub',[{name:'hestia',pid:12,port:4317},{name:'dio',pid:null}]);
  assert.equal(registry.apps[0].installs.length,1);
  assert.equal(updated.apps[1].installs,undefined);
  const revision = 'a'.repeat(40);
  const report = { appId:'dot', status:'running', revision };
  const options = { services:{}, inspectLocal:()=>({...report,up:true}), inspect:()=>({}) };
  const hub = await collectInstances({...options,registry:updated,here:'hub',peers:[]});
  assert.equal(hub[1].openUrl,'http://127.0.0.1:4317/');
  assert.equal(hub[1].revision,revision);
  const laptop = await collectInstances({...options,registry,here:'laptop',peers:['hub'],request:async()=>({'dot@hub':report})});
  assert.equal(laptop[1].revision,revision);
  assert.equal(laptop[1].openUrl,null);
});

test('a draining worker without a listener stays unreachable despite stale peer routing', async () => {
  const reg = {apps:[{id:'hermes',path:'apps/hermes',installs:[{device:'here'}]}]};
  const registry = withWorkers(reg,'here',[{name:'hermes',port:4950,pid:3}]);
  assert.equal(registry.apps[0].installs[0].url,'http://127.0.0.1:4950/');
  assert.equal(reg.apps[0].installs[0].url,undefined);
  const [row] = await collectInstances({registry,here:'away',peers:['here'],
    services:{here:{hermes:'https://stale.invalid/'}},inspect:async()=>({up:true,preview:true}),
    request:async()=>({'hermes@here':{status:'unreachable'}})});
  assert.equal(row.status,'unreachable');
  assert.equal(row.openUrl,null);
  assert.equal(row.previewUrl,null);
});
