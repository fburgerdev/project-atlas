import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createRunner } from '../runner.mjs';
import { createLyraIntegration } from '../lyra-integration.mjs';
import { createTransferCoordinator, transferAdapters } from '../transfer-coordinator.mjs';
import { openDb } from '../../lyra/server/db.js';
import * as lyraRecipe from '../../lyra/server/handover.js';
import { createDataHome } from '../datahome.mjs';

test('two device-local Lyra databases move through a bare Git home and return without crossing logins', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-lyra-git-'));
  const nodes = {};
  let afterCapture;
  t.after(async () => {
    await Promise.all(Object.values(nodes).map(node => node.runner.stopAll()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const repo = path.join(root, 'shared.git'), seed = path.join(root, 'seed');
  const git = (...args) => execFileSync('git', args, { stdio: 'pipe', windowsHide: true });
  git('init', '--bare', '-b', 'main', repo); git('init', '-b', 'main', seed);
  git('-C', seed, '-c', 'user.name=Atlas', '-c', 'user.email=atlas@localhost', 'commit', '--allow-empty', '-m', 'seed');
  git('-C', seed, 'push', repo, 'HEAD:main');
  for (const device of ['a','b']) {
    const dir = path.join(root, device), legacy = path.join(dir, 'old'), runtime = path.join(dir, 'data-project-atlas', 'apps', 'lyra');
    const app = path.join(dir, 'apps', 'lyra');
    await fs.mkdir(path.join(app, 'server'), { recursive: true });
    const socket = net.createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    await fs.writeFile(path.join(app, 'atlas.json'), JSON.stringify({ port, health: '/api/health',
      local: { start: ['node','server/index.js'], dataEnv: 'MUSIC_DATA' },
      transfer: { lifecycle: 'lyra-ipc-v1', data: 'apps/lyra' } }));
    await fs.writeFile(path.join(app, 'package.json'), '{"type":"module"}');
    await fs.writeFile(path.join(app,'server','index.js'), `
      import http from 'node:http';
      import fs from 'node:fs';
      const server = http.createServer((_, res) => {
        res.writeHead(fs.existsSync('unhealthy') ? 503 : 200); res.end();
      }).listen(+process.env.PORT, '127.0.0.1', () => process.send({atlas:'ready'}));
      process.on('message', msg => {
        if (msg.atlas === 'drain') server.close(() => process.send({atlas:'drained'}, () => process.exit(0)));
      });
    `);
    await fs.mkdir(legacy, { recursive: true });
    await fs.writeFile(path.join(legacy, 'spotify.local.json'),
      JSON.stringify({ spotify_tokens: { refresh: 'private-test-login-' + device } }), { mode: 0o600 });
    if (device === 'a') {
      const db = openDb(path.join(legacy, 'music.db'));
      db.prepare('INSERT INTO known VALUES (?)').run('first');
      db.close();
    }
    const home = createDataHome({ dir: path.join(dir, 'data-project-atlas'), device, managedLyra: true, repo, stateFile: path.join(dir,'home.json') });
    await home.init({ standby: true });
    const activating = new Set();
    const runner = createRunner({ repo: dir, names: [], logDir: dir, stateFile: path.join(dir, 'timers.json'),
      dataFor: () => runtime, launchAllowed: () => peer.mayRun() && (transfers.permitsRun('lyra') || activating.has('lyra')) });
    const api = { ...home.publication, async publish(input) {
      if (afterCapture) await afterCapture();
      return home.publication.publish(input);
    } };
    const peer = createLyraIntegration({ file: path.join(dir, 'grant.json'), api, runtime,
      atlasDir: dir, device, legacy, backup: legacy, initialOwner: 'a', service() {}, runtimeReady() {},
      // Simulate the other Node runtime's SQLite last-writer stamp in Git.
      recipe: async () => device === 'b' ? lyraRecipe : {
        ...lyraRecipe,
        captureLyra(dir) {
          const files = lyraRecipe.captureLyra(dir);
          if (!files['music.db']) return files;
          const bytes = Buffer.from(files['music.db'], 'base64');
          bytes.writeUInt32BE(bytes.readUInt32BE(96) === 3054001 ? 3050002 : 3054001, 96);
          return { 'music.db': bytes.toString('base64') };
        },
      },
      canPublish: () => runner.transfer.inspect('lyra').running,
    });
    const adapters = transferAdapters({ runner, activating, preflight: async () => 'same-recipe',
      installed() {}, data: { preflight: (_, {role}) => peer.preflight(role),
        publish: (_, base, move) => peer.publishFinal(base, move),
        receive: (_, revision, move) => peer.receive(revision, move) } });
    const transfers = createTransferCoordinator({ file: path.join(dir, 'journal'), device: () => device,
      peers: () => [device === 'a' ? 'b' : 'a'],
      ...adapters,
      start: async (name, id, move) => { await peer.activate(move); await adapters.start(name); },
      request: (target, op, msg) => nodes[target].transfers.receive(device, op, msg),
    });
    nodes[device] = { peer, transfers, runtime, runner };
    await runner.init();
    await peer.prepare();
  }
  await nodes.a.runner.add('lyra');
  for (let i = 0; i < 100 && !nodes.a.runner.transfer.inspect('lyra').supported; i++) await delay(50);
  const clone = path.join(root, 'a', 'data-project-atlas');
  const rate = value => {
    const db = new DatabaseSync(path.join(nodes.a.runtime,'music.db'));
    try { db.prepare("INSERT OR REPLACE INTO tracks(id,artist_id,artist_name,title,outcome,added_at) VALUES(1,2,'artist','track',?,3)").run(value); }
    finally { db.close(); }
  };
  rate('like');
  afterCapture = () => rate('played');
  await nodes.a.peer.tick();
  afterCapture = null;
  const clean = path.join(root,'clean');
  git('clone','-b','main',repo,clean);
  const publishedRating = () => {
    const db = new DatabaseSync(path.join(clean,'apps','lyra','music.db'),{readOnly:true});
    try { return db.prepare('SELECT outcome FROM tracks WHERE id=1').get().outcome; }
    finally { db.close(); }
  };
  assert.equal(publishedRating(),'like');
  await nodes.a.peer.tick();
  git('-C',clean,'pull','--ff-only');
  assert.equal(publishedRating(),'played');
  const edited = new DatabaseSync(path.join(nodes.a.runtime, 'music.db'));
  edited.prepare('INSERT INTO known VALUES (?)').run('offline'); edited.close();
  git('-C', clone, 'remote', 'set-url', 'origin', path.join(root, 'disconnected.git'));
  await assert.rejects(nodes.a.peer.tick());
  assert.equal(nodes.a.peer.status().pending, true);
  await fs.access(path.join(root, 'a', 'pending-lyra-publication', 'pending.json'));
  git('-C', clone, 'remote', 'set-url', 'origin', repo);
  await nodes.a.peer.tick();
  assert.equal(nodes.a.peer.status().pending, false);
  const unhealthy = path.join(root,'b','apps','lyra','unhealthy');
  const competing = path.join(nodes.b.runtime, 'music.db');
  const separate = openDb(competing);
  separate.prepare('INSERT INTO known VALUES (?)').run('local-only');
  separate.close();
  await assert.rejects(nodes.a.transfers.move('lyra', 'b'), /Competing Lyra database/);
  const preserved = new DatabaseSync(competing, {readOnly: true});
  assert.ok(preserved.prepare('SELECT key FROM known WHERE key=?').get('local-only'));
  preserved.close();
  await fs.rename(competing, path.join(root, 'preserved.db'));
  const retryId = nodes.a.transfers.records().lyra.id;
  await fs.writeFile(unhealthy, '');
  // The target may have restored the database before its applying journal
  // advanced. Retrying the original release must still accept only its rows.
  const receive = nodes.b.peer.receive;
  let interrupted = true;
  nodes.b.peer.receive = async (...args) => {
    await receive(...args);
    if (interrupted) { interrupted = false; throw Error('interrupted after restore'); }
  };
  await assert.rejects(nodes.a.transfers.move('lyra', 'b', retryId), /interrupted after restore/);
  assert.equal(nodes.b.transfers.records().lyra.phase, 'applying');
  assert.equal(nodes.b.peer.mayRun(), false);
  await assert.rejects(nodes.a.transfers.move('lyra', 'b', retryId), /startup was not verified/);
  assert.equal(nodes.b.transfers.permitsRun('lyra'), false);
  await fs.unlink(unhealthy);
  const out = await nodes.a.transfers.move('lyra', 'b', nodes.a.transfers.records().lyra.id);
  assert.ok(await nodes.b.runner.health('lyra'));
  assert.equal(nodes.a.runner.transfer.inspect('lyra').running, false);
  const db = new DatabaseSync(path.join(nodes.b.runtime, 'music.db'));
  assert.equal(db.prepare('SELECT key FROM known').get().key, 'first');
  db.prepare('INSERT INTO known VALUES (?)').run('second'); db.close();
  await nodes.b.transfers.move('lyra', 'a', null, out.id);
  const returned = new DatabaseSync(path.join(nodes.a.runtime, 'music.db'));
  assert.deepEqual(returned.prepare('SELECT key FROM known ORDER BY key').all().map(row => row.key), ['first','offline','second']);
  returned.close();
  for (const [device, { runtime }] of Object.entries(nodes))
    assert.equal(JSON.parse(await fs.readFile(path.join(runtime, 'spotify.local.json'))).spotify_tokens.refresh, 'private-test-login-' + device);
  assert.ok(await nodes.a.runner.health('lyra'));
  assert.equal(nodes.b.runner.transfer.inspect('lyra').running, false);
});
