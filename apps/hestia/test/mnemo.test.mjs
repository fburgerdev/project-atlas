// The vault on Mnemo (`vault.mode: "atlas"`): the app keeps a partial clone of the data repo,
// checked out only in apps/mnemo, reads the vault there, and never pushes: the brain update's
// commit and a vault thread's branch go to Atlas, which merges and pushes. Played here by a
// local bare "data repo" that refuses every push not made by the fake Atlas, and a fake Atlas
// that serves POST /api/data/merge the way apps/atlas/datahome.mjs mergeFrom does.

import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, freePort, until } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-ai-mnemo-'));
const hub = path.join(dir, 'hub');
const dataRepo = path.join(hub, 'fburgerdev', 'data-project-atlas.git');
const brainRepo = path.join(hub, 'fburgerdev', 'brain.git'); // never made: nothing may touch it
const data = path.join(dir, 'data');
const chronosKey = randomUUID();
const atlasHome = path.join(dir, 'atlas-home');
const pushLog = path.join(dir, 'pushes.log');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// The data repo: Mnemo's folder, another app's folder and a file at the root.
fs.mkdirSync(path.dirname(dataRepo), { recursive: true });
git(dir, 'init', '--bare', '-b', 'main', dataRepo);
// Every push is written down; one without ATLAS_PUSH=1 (not by Atlas) is refused.
fs.writeFileSync(path.join(dataRepo, 'hooks', 'pre-receive'), `#!/bin/sh\necho "push by=\${ATLAS_PUSH:-someone-else}" >> "${pushLog.replace(/\\/g, '/')}"\n[ "$ATLAS_PUSH" = "1" ] || { echo "only Atlas pushes to the data repo" >&2; exit 1; }\n`);
// On Linux git skips a hook that is not executable (Windows runs it regardless).
fs.chmodSync(path.join(dataRepo, 'hooks', 'pre-receive'), 0o755);
const seed = path.join(dir, 'seed');
git(dir, 'clone', dataRepo, seed);
const files = {
  'README.md': '# data\n',
  'apps/chronos/entries.json': '[]\n',
  'apps/mnemo/AGENTS.md': '# vault\n',
  'apps/mnemo/Scratchpad.md': 'private scratch\n',
  'apps/mnemo/Agent/Instructions.md': '# Instructions\n',
  'apps/mnemo/Core/Next Actions.md': '- [ ] something\n',
};
for (const [f, text] of Object.entries(files)) {
  fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true });
  fs.writeFileSync(path.join(seed, f), text);
}
git(seed, 'checkout', '-B', 'main');
git(seed, 'add', '-A');
git(seed, 'commit', '-m', 'seed');
execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: seed, env: { ...process.env, ATLAS_PUSH: '1' }, stdio: 'ignore' });
// The guard works: a push that is not Atlas's is refused and written down.
fs.writeFileSync(path.join(seed, 'stray.md'), 'x\n');
git(seed, 'add', '-A');
git(seed, 'commit', '-m', 'not by Atlas');
assert.throws(() => execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: seed, env: { ...process.env, ATLAS_PUSH: '' }, stdio: 'ignore' }), 'the data repo refuses a push not made by Atlas');
assert.match(fs.readFileSync(pushLog, 'utf8'), /by=someone-else/);
fs.rmSync(pushLog, { force: true });
git(dir, 'clone', '-q', dataRepo, atlasHome);

// The fake Atlas: its data home merges what it is handed and pushes, as the only writer.
const merges = [];
let atlasUp = true;
const atlasPort = await freePort();
const atlas = http.createServer((req, res) => {
  if (!atlasUp) { req.socket.destroy(); return; }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'GET' && req.url === '/api/data') return send(200, { home: { ready: true } });
    if (req.method === 'POST' && req.url === '/api/data/merge') {
      const { from, ref, message } = JSON.parse(body || '{}');
      merges.push({ from, ref, message });
      try {
        git(atlasHome, 'fetch', '-q', '--no-tags', from, ref);
        git(atlasHome, 'merge', '--no-edit', '-q', '-m', message || `merge ${ref}`, 'FETCH_HEAD');
        execFileSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/main'], { cwd: atlasHome, env: { ...process.env, ATLAS_PUSH: '1' }, stdio: 'ignore' });
        return send(200, { ok: true, sha: git(atlasHome, 'rev-parse', 'HEAD').trim() });
      } catch (err) {
        try { git(atlasHome, 'merge', '--abort'); } catch { /* nothing to abort */ }
        return send(500, { error: `the merge did not go cleanly, nothing changed: ${err.message.split('\n')[0]}` });
      }
    }
    send(404, { error: 'not here' });
  });
});
await new Promise((r) => atlas.listen(atlasPort, '127.0.0.1', r));

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({
  port, brainRepo, dataRepo: '', repoBase: hub, cards: { auto: false }, autoMerge: true,
  vault: { mode: 'atlas', repo: dataRepo, prefix: 'apps/mnemo', atlasUrl: `http://127.0.0.1:${atlasPort}` },
}));
const server = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
  env: { ...process.env, CHRONOS_SERVICE_KEY: chronosKey, CHRONOS_URL: 'http://127.0.0.1:9', APP_AI_FAKE: '1', APP_AI_FAKE_SPEED: '0.05', APP_AI_DATA: data, APP_AI_FAKE_GITHUB: '1' },
  stdio: ['ignore', fs.openSync(path.join(dir, 'server.log'), 'w'), fs.openSync(path.join(dir, 'server.log'), 'a')],
});
test.after(() => {
  if (process.env.KEEP) console.log(fs.readFileSync(path.join(dir, 'server.log'), 'utf8'));
  atlas.close();
  return cleanup(dir, [server]);
});

const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* text */ }
  return { status: res.status, data: parsed };
};
const thread = async (id) => (await call('GET', `/api/threads/${id}`)).data;
async function turn(id, text) {
  const before = (await thread(id)).messages.filter((m) => m.role === 'assistant').length;
  await call('POST', `/api/threads/${id}/messages`, { text });
  return until(async () => { const t = await thread(id); return t.thread.state === 'ready' && t.messages.filter((m) => m.role === 'assistant').length > before ? t : null; }, `answer in ${id}`, 45000);
}
const clone = path.join(data, 'mnemo');
const vault = path.join(clone, 'apps', 'mnemo');
const pushesNotByAtlas = () => (fs.existsSync(pushLog) ? fs.readFileSync(pushLog, 'utf8') : '').split('\n').filter((l) => l && !l.includes('by=1'));
const lastRun = async (n) => until(async () => { const r = (await call('GET', '/api/brain/runs')).data.runs; return r.length >= n && r[0].finishedAt ? r[0] : null; }, `brain update ${n} finished`, 60000);

test('the clone is the data repo, partial and checked out only in apps/mnemo; the vault is that folder', async () => {
  await until(async () => { try { return (await call('GET', '/api/state')).data.brain.brain.ready; } catch { return false; } }, 'vault cloned', 60000);
  assert.ok(fs.existsSync(path.join(vault, 'AGENTS.md')));
  assert.ok(fs.existsSync(path.join(vault, 'Core', 'Next Actions.md')));
  assert.ok(!fs.existsSync(path.join(clone, 'README.md')), 'nothing outside apps/mnemo is checked out');
  assert.ok(!fs.existsSync(path.join(clone, 'apps', 'chronos')), 'another app\'s folder is not checked out');
  assert.ok(!fs.existsSync(path.join(vault, 'Scratchpad.md')), 'the hidden paths stay hidden');
  assert.equal(git(clone, 'config', 'remote.origin.partialclonefilter').trim(), 'blob:none');
  assert.match(git(clone, 'sparse-checkout', 'list'), /\/apps\/mnemo\//);
  assert.ok(!fs.existsSync(path.join(data, 'brain')), 'no clone of the old brain repo');
  // The app reads the vault from that folder.
  const note = await call('GET', `/api/vault?link=${encodeURIComponent('Next Actions')}`);
  assert.equal(note.status, 200);
  assert.equal(note.data.path, 'Core/Next Actions.md');
});

test('a brain update commits only in apps/mnemo and hands the commit to Atlas; nothing is pushed from the app', async () => {
  const t = (await call('POST', '/api/threads', { text: 'First topic' })).data.thread;
  await until(async () => (await thread(t.id)).thread.state === 'ready', 'first thread ready');
  const before = git(dataRepo, 'rev-parse', 'main').trim();
  assert.equal((await call('POST', '/api/brain/extract', {})).data.started, true);
  const run = await lastRun(1);
  assert.equal(run.status, 'updated');
  assert.equal(run.pushed, true, run.pushError);
  assert.equal(merges.length, 1, 'one hand-over to Atlas');
  assert.equal(merges[0].ref, 'main');
  assert.equal(path.resolve(merges[0].from), path.resolve(clone));
  const subjects = git(dataRepo, 'log', '--format=%s', `${before}..main`).trim().split('\n');
  assert.deepEqual(subjects, ['thinking: stand-in brain update from the app'], 'one commit per brain update, as made');
  const touched = git(dataRepo, 'show', '--name-only', '--format=', 'main').trim().split('\n');
  assert.ok(touched.length && touched.every((f) => f.startsWith('apps/mnemo/')), touched.join(', '));
  assert.ok(touched.includes('apps/mnemo/Core/App Test.md'));
  assert.equal(git(dataRepo, 'show', 'main:apps/mnemo/Scratchpad.md'), 'private scratch\n');
  assert.equal(git(dataRepo, 'show', 'main:apps/chronos/entries.json'), '[]\n');
  assert.deepEqual(pushesNotByAtlas(), [], 'only Atlas pushed');
  assert.equal(git(clone, 'rev-parse', 'HEAD').trim(), git(dataRepo, 'rev-parse', 'main').trim(), 'the clone fast-forwarded to main');
});

test('Atlas not there: the commit stays here, counted as unpushed, and goes over once Atlas answers', async () => {
  atlasUp = false;
  const t = (await call('POST', '/api/threads', { text: 'Second topic' })).data.thread;
  await until(async () => (await thread(t.id)).thread.state === 'ready', 'second thread ready');
  const before = git(dataRepo, 'rev-parse', 'main').trim();
  await call('POST', '/api/brain/extract', {});
  const run = await lastRun(2);
  assert.equal(run.pushed, false);
  assert.match(run.pushError, /Atlas is not reachable/);
  assert.equal(git(dataRepo, 'rev-parse', 'main').trim(), before, 'GitHub did not get it');
  assert.equal(git(clone, 'log', '-1', '--format=%s').trim(), 'thinking: stand-in brain update from the app', 'committed here');
  await until(async () => (await call('GET', '/api/state')).data.brain.brain.unpushed === 1, 'counted as unpushed');

  atlasUp = true;
  await call('POST', '/api/brain/refresh', {});
  await until(() => git(dataRepo, 'rev-parse', 'main').trim() !== before, 'Atlas took it on the retry');
  assert.equal(git(dataRepo, 'log', '-1', '--format=%s', 'main').trim(), 'thinking: stand-in brain update from the app');
  await until(async () => (await call('GET', '/api/state')).data.brain.brain.unpushed === 0, 'nothing left unpushed');
  assert.deepEqual(pushesNotByAtlas(), []);
});

test('a thread that opens the vault as brain works in a worktree of the clone and ships through Atlas', async () => {
  const made = (await call('POST', '/api/threads', { text: 'Rename a folder in the vault' })).data.thread;
  await until(async () => (await thread(made.id)).thread.state === 'ready', 'vault thread ready');
  const handed = merges.length;
  const done = await turn(made.id, 'REPO-TEST=brain please');
  assert.equal(done.thread.repo, 'fburgerdev/brain', 'still opened by the name brain');
  await until(() => {
    try { return git(dataRepo, 'show', 'main:apps/mnemo/CHANGED-BY-CLAUDE.md').startsWith('Changed in a turn'); } catch { return false; }
  }, 'the branch is in main of the data repo', 60000);
  assert.ok(merges.length > handed, 'handed to Atlas');
  assert.match(merges.at(-1).ref, /^claude\/rename-a-folder-in-the-vault-/);
  const touched = git(dataRepo, 'diff', '--name-only', 'main~1', 'main').trim().split('\n');
  assert.deepEqual(touched, ['apps/mnemo/CHANGED-BY-CLAUDE.md']);
  assert.deepEqual(pushesNotByAtlas(), [], 'the branch itself was never pushed');
  assert.equal(git(dataRepo, 'branch', '--list', 'claude/*').trim(), '', 'no branch of the thread on GitHub');
  await until(async () => (await thread(made.id)).thread.repoBranch === '', 'the thread\'s branch is done');
  await until(() => fs.existsSync(path.join(vault, 'CHANGED-BY-CLAUDE.md')), 'the vault every thread reads has it');
  assert.ok(!fs.existsSync(path.join(data, 'repos', 'fburgerdev', 'brain')), 'brain itself was never cloned');
  assert.ok(!fs.existsSync(brainRepo));
});

test('Chronos checks the pulled Mnemo calendar under the writer lock and publishes through Atlas', async () => {
  const hash = value => createHash('sha256').update(value).digest('hex');
  const submit = (body, key = chronosKey) => fetch(base + '/api/chronos/calendar-write', {
    method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const first = { beforeHash: hash(''), text: '# Calendar\n' };
  assert.equal((await submit(first, 'incorrect')).status, 403);
  const response = await submit(first);
  assert.equal(response.status, 200, await response.text());
  const file = 'main:apps/mnemo/Core/Calendar.md';
  assert.equal(git(dataRepo, 'show', file), first.text);
  // An independent Atlas publication is newer than Hestia's checkout.
  fs.appendFileSync(path.join(atlasHome, 'apps/mnemo/Core/Calendar.md'), 'new row\n');
  git(atlasHome, 'add', 'apps/mnemo/Core/Calendar.md');
  git(atlasHome, 'commit', '-m', 'newer calendar');
  execFileSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/main'], { cwd: atlasHome, env: { ...process.env, ATLAS_PUSH: '1' } });
  const stale = await submit({ beforeHash: hash(first.text), text: '# Older calendar\n' });
  assert.equal(stale.status, 409);
  assert.equal(git(dataRepo, 'show', file), '# Calendar\nnew row\n');
  const beforeHash = hash(fs.readFileSync(path.join(vault, 'Core', 'Calendar.md'), 'utf8'));
  const races = await Promise.all(['one', 'two'].map(title => submit({ beforeHash, text: '# ' + title + '\n' })));
  assert.equal(races.filter(r => r.ok).length, 1, 'only one concurrent replacement can commit');
  assert.ok(races.some(r => r.status === 503 || r.status === 409));
  assert.match(git(dataRepo, 'show', file), /^# (one|two)\n$/);
  assert.deepEqual(pushesNotByAtlas(), []);
});

test('changedPaths reports vault paths, and discardChanges touches nothing outside apps/mnemo', async () => {
  // brain.js on a clone of its own, in this process.
  const brain = await import('../server/brain.js');
  const { applyVaultMode } = await import('../server/config.js');
  const own = path.join(dir, 'own-mnemo');
  const cfg = applyVaultMode({ brainDir: path.join(dir, 'unused-brain'), brainRepo, brainBranch: 'main', hiddenPaths: ['Scratchpad.md'], protectedPaths: [], vault: { mode: 'atlas', repo: dataRepo, prefix: 'apps/mnemo', dir: own, atlasUrl: 'http://127.0.0.1:9' } });
  assert.equal(cfg.brainDir, path.join(own, 'apps', 'mnemo'));
  brain.initBrain(cfg);
  assert.equal((await brain.ensureClone()).ready, true);
  const ownVault = cfg.brainDir;
  // Outside the vault: a file at the root and one in another app's folder, never the vault's.
  fs.writeFileSync(path.join(own, 'outside.txt'), 'keep\n');
  fs.mkdirSync(path.join(own, 'apps', 'chronos'), { recursive: true });
  fs.writeFileSync(path.join(own, 'apps', 'chronos', 'stray.json'), 'keep\n');
  // Inside: an edit, a new file and a staged new file.
  fs.appendFileSync(path.join(ownVault, 'Core', 'Next Actions.md'), '- [ ] more\n');
  fs.writeFileSync(path.join(ownVault, 'Core', 'New.md'), 'new\n');
  fs.writeFileSync(path.join(ownVault, 'Staged.md'), 'staged\n');
  git(ownVault, 'add', 'Staged.md');
  assert.deepEqual((await brain.changedPaths()).sort(), ['Core/New.md', 'Core/Next Actions.md', 'Staged.md']);
  await brain.discardChanges();
  assert.deepEqual(await brain.changedPaths(), []);
  assert.equal(fs.readFileSync(path.join(ownVault, 'Core', 'Next Actions.md'), 'utf8').replace(/\r\n/g, '\n'), '- [ ] something\n');
  assert.ok(!fs.existsSync(path.join(ownVault, 'Core', 'New.md')));
  assert.ok(!fs.existsSync(path.join(ownVault, 'Staged.md')));
  assert.equal(fs.readFileSync(path.join(own, 'outside.txt'), 'utf8'), 'keep\n', 'the root is not touched');
  assert.equal(fs.readFileSync(path.join(own, 'apps', 'chronos', 'stray.json'), 'utf8'), 'keep\n', 'another app\'s folder is not touched');
  assert.equal(git(own, 'status', '--porcelain', '--untracked-files=all').trim().split('\n').sort().join('|'), '?? apps/chronos/stray.json|?? outside.txt');
});
