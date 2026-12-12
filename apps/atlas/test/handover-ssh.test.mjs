import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {sshTransfer} from '../transfer-ssh.mjs';

test('SSH launches a fixed helper and authenticates only on the receiving device', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-ssh-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const token = randomUUID();
  const server = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    assert.equal(req.headers['x-atlas-device'], 'source');
    assert.equal(req.url, '/api/handovers/peer/status');
    res.end(JSON.stringify({phase:'starting'}));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  await fs.writeFile(path.join(dir, 'handover-loopback.json'), JSON.stringify({token, port:server.address().port}));
  const execute = (command, args, opts, callback) => {
    assert.equal(command, 'ssh');
    assert.deepEqual(args.slice(-2), ['pi', 'node -']);
    assert.ok(args.includes('StrictHostKeyChecking=yes'));
    return execFile(process.execPath, ['-'], {...opts, env:{...process.env, ATLAS_DATA:dir}}, callback);
  };
  assert.deepEqual(await sshTransfer('pi', 'source', 'status', {app:'athena'}, execute), {phase:'starting'});
});

test('bootstrap finds the running service data directory when the SSH login has no Atlas environment', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-service-ssh-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const data = path.join(root,'private-service-data'), preload = path.join(root,'service-context.cjs');
  await fs.mkdir(data);
  const token = randomUUID();
  const server = http.createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(req.url,'/api/handovers/peer/identify');
    assert.equal(req.headers.authorization,'Bearer '+token);
    assert.deepEqual(JSON.parse(Buffer.concat(chunks)).paths,{data:await fs.realpath(data),checkout:null});
    res.end(JSON.stringify({device:'hub',runtimeConfigured:false}));
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  await fs.writeFile(path.join(data,'handover-loopback.json'),JSON.stringify({token,port:server.address().port}));
  // Only the process manager and procfs are synthetic. Run the actual SSH
  // helper in a different working directory, with no inherited Atlas paths.
  await fs.writeFile(preload,`
    const fs = require('node:fs'), cp = require('node:child_process');
    const read = fs.readFileSync, real = fs.realpathSync;
    Object.defineProperty(process,'platform',{value:'linux'});
    cp.spawnSync = (bin,args) => {
      if (bin !== 'systemctl' || !args.includes('--user') || !args.includes('MainPID')) throw Error('unexpected command');
      return args.includes('app-atlas.service') ? {status:0,stdout:'321'} : {status:1,stdout:''};
    };
    fs.readFileSync = (file,...args) => file === '/proc/321/environ' ? 'ATLAS_DATA=private-service-data' : read(file,...args);
    fs.realpathSync = (file,...args) => file === '/proc/321/cwd' ? process.env.FIXTURE_ROOT : real(file,...args);
  `);
  const execute = (_cmd,args,opts,callback) => {
    assert.equal(args.at(-2),'flo@hub');
    const env = {...process.env,FIXTURE_ROOT:root};
    delete env.ATLAS_DATA; delete env.ATLAS_PROJECT_REPO;
    return execFile(process.execPath,['--require',preload,'-'],{...opts,env},callback);
  };
  assert.deepEqual(await sshTransfer('flo@hub','source','identify',{},execute),{device:'hub',runtimeConfigured:false});
});
