import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {locateHub,publishedServices,publishService} from '../peer-routes.mjs';
import {privatePairing} from '../peer-pairing.mjs';

test('discovery ignores unrelated hosts, redirects, false identities and non-Hub services',async () => {
  const peer = {dns:'pi.example.ts.net',id:'pi',online:true};
  const candidates = ['https://elsewhere.test/','http://pi.example.ts.net/','https://pi.example.ts.net:8443/'];
  const calls = [];
  const valid = {protocol:'atlas-hub-v1',device:'pi',dns:peer.dns};
  const result = await locateHub(peer,candidates,async (url,options) => {
    calls.push(url.href);
    assert.equal(options.redirect,'error');
    return Response.json(url.port ? {...valid,device:'other'} : valid);
  });
  assert.equal(result,'https://pi.example.ts.net/');
  assert.equal(calls.length,2);
  for (const body of ['web server','x'.repeat(4097),'{}']) {
    assert.equal(await locateHub(peer,[],async () => new Response(body,{headers:{'Content-Type':'application/json'}})),null);
  }
});

test('private publication preserves occupied ports, excludes Funnel and reuses a verified route',async () => {
  const dns = 'pi.example.ts.net';
  const status = {TCP:{443:{HTTPS:true}},Web:{[dns+':443']:{Handlers:{'/':{Proxy:'http://127.0.0.1:4700'}}}},AllowFunnel:{[dns+':443']:true}};
  let writes = 0;
  const run = async (command,args) => {
    assert.equal(command,'tailscale');
    if (args[1] === 'status') return {ok:true,out:JSON.stringify(status)};
    assert.deepEqual(args,['serve','--bg','--https=8443','http://127.0.0.1:4700']);
    writes++;
    status.TCP[8443] = {HTTPS:true};
    status.Web[dns+':8443'] = {Handlers:{'/':{Proxy:args[3]}}};
    return {ok:true};
  };
  assert.equal(publishedServices(status,dns,{atlas:4700}).atlas,undefined);
  for (let i=0;i<2;i++) assert.equal(await publishService(run,dns,'atlas',4700),'https://'+dns+':8443/');
  assert.equal(writes,1);
});

test('publication reports ambiguous mappings and resumes after a one-time permission step', async () => {
  const dns = 'hub.test.ts.net';
  const proxy = {Proxy:'http://127.0.0.1:4700'};
  const status = {TCP:{443:{HTTPS:true}},Web:{[dns+':443']:{Handlers:{'/one/':proxy,'/two/':proxy}}}};
  assert.throws(() => publishedServices(status,dns,{atlas:4700}), /Multiple private routes for atlas/);
  status.Web[dns+':443'].Handlers = {};
  const run = async (_bin, args) => args[1] === 'status'
    ? {ok:true,out:JSON.stringify(status)} : {ok:false,err:'Permission denied'};
  await assert.rejects(publishService(run,dns,'atlas',4700), /hub\.test\.ts\.net.*tailscale serve --bg --https=8443 http:\/\/127\.0\.0\.1:4700/);
  status.TCP[8443] = {HTTPS:true};
  status.Web[dns+':8443'] = {Handlers:{'/hub/':proxy}};
  assert.equal(await publishService(run,dns,'atlas',4700),'https://hub.test.ts.net:8443/hub/');
});

test('pair credentials survive an interrupted exchange and conflicting devices cannot overwrite them',async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-pair-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const source = privatePairing(path.join(root,'a'));
  const target = privatePairing(path.join(root,'b'));
  const token = source.token('b');
  target.pair('a','https://a.example.ts.net/',token);
  assert.equal(privatePairing(path.join(root,'a')).token('b'),token);
  target.pair('a','https://a.example.ts.net/',token);
  source.pair('b','https://b.example.ts.net/',token);
  assert.equal(target.read('a').token,source.read('b').token);
  assert.throws(() => target.pair('a','https://other.example.ts.net/',token),/disagree/);
  assert.throws(() => target.read('../bad'),/Invalid/);
});

test('private app access requires matching untagged Tailscale users', async () => {
  const {sameAccountLogin} = await import('../peer-routes.mjs');
  const remote = {DNSName:'laptop.test.ts.net.',UserID:10};
  const status = {BackendState:'Running',Self:{UserID:10},User:{10:{LoginName:'owner@example.test'}},Peer:{remote}};
  assert.equal(sameAccountLogin(status,'laptop'),'owner@example.test');
  assert.equal(sameAccountLogin(status,'another'),null);
  remote.UserID = 11;
  assert.equal(sameAccountLogin(status,'laptop'),null);
  remote.UserID = 10;
  remote.Tags = ['tag:server'];
  assert.equal(sameAccountLogin(status,'laptop'),null);
});

test('named Linux setup retries a denied Serve operation without a password prompt and verifies the mapping',async()=>{
  const dns = 'hub.test.ts.net';
  const status = {TCP:{443:{HTTPS:true}},Web:{}};
  const run = async (command,args)=>{
    if (args[1]==='status') return {ok:true,out:JSON.stringify(status)};
    if (command==='tailscale') return {ok:false,err:'Permission denied'};
    assert.equal(command,'sudo');
    assert.deepEqual(args,['-n','tailscale','serve','--bg','--https=8443','http://127.0.0.1:14000']);
    status.TCP[8443]={HTTPS:true};
    status.Web[dns+':8443']={Handlers:{'/':{Proxy:args.at(-1)}}};
    return {ok:true};
  };
  assert.equal(await publishService(run,dns,'atlas',14000,{allowSudo:true}),'https://hub.test.ts.net:8443/');
});
