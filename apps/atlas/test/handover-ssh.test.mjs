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
