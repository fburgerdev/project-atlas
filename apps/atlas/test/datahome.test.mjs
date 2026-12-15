import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDataHome, appsIn, dayName } from '../datahome.mjs';
import { createStore } from '../datarepo.mjs';
import { createInspector } from '../../../packages/lib-ui/inspector-server.mjs';

const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const sqlite = await import('node:sqlite').catch(() => null);

function remote() {
  const root = mkdtempSync(path.join(tmpdir(), 'atlas-home-'));
  const bare = path.join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const w = path.join(root, 'w');
  execFileSync('git', ['clone', '-q', bare, w]);
  writeFileSync(path.join(w, 'README.md'), '# data-project-atlas\n');
  g(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  g(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  g(w, 'push', '-q', 'origin', 'HEAD:main');
  return { root, bare };
}
const count = (bare, ref = 'main') => Number(g(bare, 'rev-list', '--count', ref));

test('checkpoint survives concurrent inspector writes, failed staging and remote recovery', async t => {
  const {root,bare} = remote();
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const dir = path.join(root,'clone');
  const now = clock('2026-12-07T09:00:00');
  const home = createDataHome({dir,repo:bare,stateFile:path.join(root,'state.json'),now});
  await home.init();
  const directory = home.folderFor('hermes');
  const journal = createInspector({directory,catalog:{app:'hermes',nodes:[{id:'hermes'},{id:'peer'}],
    operations:[{id:'sample',from:'hermes',to:'peer',method:'GET'}]}});
  await journal.record('sample',200);
  await Promise.all([home.tick(), ...Array.from({length:80}, () => journal.record('sample',200))]);
  assert.equal(home.status.error,null);
  const files = g(bare,'ls-tree','-r','--name-only','checkpoint','apps/hermes');
  assert.equal(files,'apps/hermes/inspector-exchanges.json');
  const saved = g(bare,'cat-file','blob','checkpoint:'+files);
  assert.ok(saved.endsWith(']'), 'Incomplete journal (' + saved.length + ' bytes): ' + saved.slice(-60));
  assert.ok(JSON.parse(saved).length);
  const previous = home.status.lastPush;
  writeFileSync(path.join(directory,'pending.json'),'[1]');
  const lock = path.join(dir,'.git','index.lock');
  writeFileSync(lock,'');
  await assert.rejects(home.save('locked'),/index\.lock/);
  assert.equal(home.status.pending,true);
  assert.match(home.status.error,/index\.lock/);
  rmSync(lock);
  g(dir,'remote','set-url','origin',path.join(root,'offline'));
  await home.tick();
  assert.match(home.status.error,/push refused/);
  assert.doesNotMatch(home.status.error,/index\.lock/);
  assert.equal(home.status.lastPush,previous);
  home.status.error = 'unrelated GitHub configuration issue';
  g(dir,'remote','set-url','origin',bare);
  now.add(15);
  await home.tick();
  assert.equal(home.status.error,'unrelated GitHub configuration issue');
  assert.equal(home.status.lastPush,now().toISOString());
  assert.equal(g(bare,'show','checkpoint:apps/hermes/pending.json'),'[1]');
});

function clock(start) {
  let t = new Date(start).getTime();
  const now = () => new Date(t);
  now.add = (min) => { t += min * 60_000; };
  return now;
}

test('which apps a list of paths touches', () => {
  assert.deepEqual(appsIn(['apps/hestia/state.json', 'apps/lyra/a/b', 'README.md', 'devices/laptop/odysseus/tabs.json', 'apps/x']), ['hestia', 'lyra', 'odysseus']);
  assert.equal(dayName(new Date(2026, 11, 7, 9)), '07-12-2026');
});

test('checkpoints replace each other on GitHub; main gets one commit a day', async () => {
  const { root, bare } = remote();
  const now = clock('2026-12-07T09:00:00');
  const home = createDataHome({ dir: path.join(root, 'clone'), repo: bare, stateFile: path.join(root, 'state.json'), now });
  assert.equal(await home.init(), true);
  const chronos = home.folderFor('chronos');
  assert.ok(existsSync(chronos));

  // The first tick of a fresh home: a checkpoint, nothing on main yet.
  writeFileSync(path.join(chronos, 'entries.json'), '[1]');
  assert.equal(await home.tick(), 'checkpoint');
  assert.equal(count(bare), 1);
  assert.equal(g(bare, 'show', 'checkpoint:apps/chronos/entries.json'), '[1]');
  assert.equal(count(bare, 'checkpoint'), 2); // main + one checkpoint on top

  // Many ticks in a day: still one checkpoint commit on top of main, never a chain.
  for (let i = 2; i <= 6; i++) {
    now.add(15);
    writeFileSync(path.join(chronos, 'entries.json'), `[${i}]`);
    assert.equal(await home.tick(), 'checkpoint');
  }
  now.add(15);
  assert.equal(await home.tick(), 'same');
  assert.equal(count(bare), 1);
  assert.equal(count(bare, 'checkpoint'), 2);
  assert.equal(g(bare, 'show', 'checkpoint:apps/chronos/entries.json'), '[6]');

  // The first tick after midnight: one commit on main, named after the day the data is from.
  now.add(15 * 60);
  const did = await home.tick();
  assert.equal(did, 'day');
  assert.equal(count(bare), 2);
  assert.equal(g(bare, 'log', '-1', '--format=%s', 'main'), '07-12-2026: chronos');
  assert.equal(g(bare, 'rev-parse', 'main'), g(bare, 'rev-parse', 'checkpoint'));
  assert.equal(home.status.pending, false);
  // A quiet next day adds nothing.
  now.add(24 * 60);
  assert.equal(await home.tick(), 'same');
  assert.equal(count(bare), 2);
  // The quarter hours of the 7th are still here, locally, and never pushed.
  const hist = await home.history('chronos');
  assert.ok(hist.filter((r) => r.kind === 'quarter').length >= 5);
  assert.ok(!g(bare, 'for-each-ref', '--format=%(refname)').includes('refs/atlas'));
});

test('save names a commit; a restore puts one app back and leaves the others', async () => {
  const { root, bare } = remote();
  const now = clock('2026-12-07T10:00:00');
  const home = createDataHome({ dir: path.join(root, 'clone'), repo: bare, stateFile: path.join(root, 'state.json'), now });
  await home.init();
  const lyra = home.folderFor('lyra'), hermes = home.folderFor('hermes');
  writeFileSync(path.join(lyra, 'a.json'), 'old');
  writeFileSync(path.join(hermes, 'items.json'), 'h1');
  const first = await home.save('first state');
  assert.match(first, /^[0-9a-f]{40}$/);
  assert.equal(g(bare, 'log', '-1', '--format=%s', 'main'), 'first state');
  assert.equal(await home.save('again'), null); // nothing new: no commit

  writeFileSync(path.join(lyra, 'a.json'), 'new');
  writeFileSync(path.join(lyra, 'extra.json'), 'x');
  writeFileSync(path.join(hermes, 'items.json'), 'h2');
  now.add(15);
  await home.tick();
  await home.restore('lyra', first);
  assert.equal(readFileSync(path.join(lyra, 'a.json'), 'utf8'), 'old');
  assert.equal(existsSync(path.join(lyra, 'extra.json')), false);
  assert.equal(readFileSync(path.join(hermes, 'items.json'), 'utf8'), 'h2');
  const subjects = g(bare, 'log', '--format=%s', 'main').split('\n');
  assert.match(subjects[0], /lyra restored to/);
  assert.match(subjects[1], /before restoring lyra/);
  await assert.rejects(home.restore('../x', first));
  await assert.rejects(home.restore('lyra', 'nope'));
});

test('SQLite files are kept as a consistent snapshot and come back on restore', { skip: !sqlite }, async () => {
  const { root, bare } = remote();
  const now = clock('2026-12-07T10:00:00');
  const home = createDataHome({ dir: path.join(root, 'clone'), repo: bare, stateFile: path.join(root, 'state.json'), now, sqlite });
  await home.init();
  const file = path.join(home.folderFor('lyra'), 'music.db');
  const db = new sqlite.DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES (\'one\')');
  const first = await home.save('one');
  assert.equal(g(bare, 'ls-tree', '--name-only', '-r', 'main').split('\n').filter((f) => f.startsWith('apps/lyra/')).join(','), 'apps/lyra/music.db.snapshot');
  db.exec('INSERT INTO t VALUES (\'two\')');
  db.close();
  now.add(1);
  await home.tick();
  await home.restore('lyra', first);
  const back = new sqlite.DatabaseSync(file);
  assert.deepEqual(back.prepare('SELECT v FROM t').all().map((r) => r.v), ['one']);
  back.close();
});

test('a manual save preserves compatible changes already published to main', async t => {
  const { root, bare } = remote();
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const now = clock('2026-12-07T10:00:00');
  const home = createDataHome({ dir: path.join(root, 'clone'), repo: bare, stateFile: path.join(root, 'state.json'), now });
  await home.init();
  // Someone pushes to main by hand.
  const w = path.join(root, 'w');
  writeFileSync(path.join(w, 'hand.txt'), 'by hand');
  g(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  g(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'by hand');
  g(w, 'push', '-q', 'origin', 'HEAD:main');
  writeFileSync(path.join(home.folderFor('chronos'), 'e.json'), '1');
  await home.save('mine');
  assert.equal(home.status.error,null);
  assert.equal(g(bare,'show','main:hand.txt'),'by hand');
  assert.equal(g(bare,'show','main:apps/chronos/e.json'),'1');
});

test("with a data home, Atlas's files are copied from the old clone once and written without git", async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'atlas-store-'));
  const seed = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'seed', 'registry.json');
  const old = path.join(root, 'data-atlas');
  mkdirSync(path.join(old, 'secrets'), { recursive: true });
  const reg = JSON.parse(readFileSync(seed, 'utf8'));
  reg.deviceNames.pi = 'Old Pi';
  writeFileSync(path.join(old, 'registry.json'), JSON.stringify(reg));
  writeFileSync(path.join(old, 'secrets', 'claude.age'), 'AGE');
  const folder = path.join(root, 'home', 'apps', 'atlas');
  const store = createStore({ dataDir: root, repo: '', seedFile: seed, folder });
  await store.init();
  assert.equal(store.status.mode, 'home');
  assert.equal((await store.read()).deviceNames.pi, 'Old Pi');
  assert.equal(await store.readText('secrets/claude.age'), 'AGE');
  reg.deviceNames.pi = 'New Pi';
  await store.write(reg, 'x');
  await store.writeText('contracts/contracts.json', '{"contracts":[]}', 'y');
  assert.equal(JSON.parse(readFileSync(path.join(folder, 'registry.json'), 'utf8')).deviceNames.pi, 'New Pi');
  assert.equal(readFileSync(path.join(old, 'registry.json'), 'utf8').includes('Old Pi'), true); // the old clone is untouched
  assert.equal(existsSync(path.join(folder, '.git')), false);
});

test("a mirrored app's folder is copied in before each checkpoint, follows deletions and excludes, and is not restored by Atlas", async () => {
  const { root, bare } = remote();
  // The data repo already holds an older copy of hestia, with a bare git mirror in it (06-12-2026).
  const w = path.join(root, 'w');
  mkdirSync(path.join(w, 'apps', 'hestia', 'codekit-data', 'mirrors', 'game.git'), { recursive: true });
  writeFileSync(path.join(w, 'apps', 'hestia', 'codekit-data', 'mirrors', 'game.git', 'HEAD'), 'ref');
  writeFileSync(path.join(w, 'apps', 'hestia', 'state.json'), 'old');
  g(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  g(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'copy of 06-12-2026');
  g(w, 'push', '-q', 'origin', 'HEAD:main');
  // Hestia's own data folder: a git clone with its rules.
  const src = path.join(root, 'app-ai');
  mkdirSync(path.join(src, 'threads', 't1'), { recursive: true });
  g(src, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(src, '.gitignore'), 'config.json\n');
  writeFileSync(path.join(src, 'config.json'), '{"token":"never"}');
  writeFileSync(path.join(src, 'state.json'), 'new');
  writeFileSync(path.join(src, 'threads', 't1', 'messages.jsonl'), '{"m":1}\n');
  mkdirSync(path.join(src, 'codekit-data', 'mirrors', 'game.git'), { recursive: true });
  writeFileSync(path.join(src, 'codekit-data', 'mirrors', 'game.git', 'HEAD'), 'ref');

  const now = clock('2026-12-07T10:00:00');
  const home = createDataHome({ dir: path.join(root, 'clone'), repo: bare, stateFile: path.join(root, 'state.json'), now, mirrors: { hestia: { from: src } } });
  await home.init();
  assert.equal(await home.tick(), 'checkpoint');
  const tree = () => g(bare, 'ls-tree', '-r', '--name-only', 'checkpoint').split('\n').filter((f) => f.startsWith('apps/hestia/')).sort();
  assert.deepEqual(tree(), ['apps/hestia/.gitignore', 'apps/hestia/state.json', 'apps/hestia/threads/t1/messages.jsonl']);
  assert.equal(g(bare, 'show', 'checkpoint:apps/hestia/state.json'), 'new');
  assert.equal(home.status.mirrors.hestia.files, 3);

  // A thread deleted in Hestia leaves the checkpoint.
  rmSync(path.join(src, 'threads', 't1'), { recursive: true });
  now.add(15);
  assert.equal(await home.tick(), 'checkpoint');
  assert.deepEqual(tree(), ['apps/hestia/.gitignore', 'apps/hestia/state.json']);
  assert.equal(readFileSync(path.join(src, 'config.json'), 'utf8'), '{"token":"never"}', 'the source is left as it was');

  // Restoring is refused with the reason; the history is there.
  await assert.rejects(home.restore('hestia', g(bare, 'rev-parse', 'main')), /not restored by Atlas.*by hand/);
  assert.ok((await home.history('hestia')).length >= 2);
});

test('a fresh clone: a database committed before is untracked, a snapshot becomes the live file; mergeFrom adds another history', async () => {
  const { root, bare } = remote();
  const w = path.join(root, 'w');
  mkdirSync(path.join(w, 'apps', 'lyra'), { recursive: true });
  mkdirSync(path.join(w, 'apps', 'chronos'), { recursive: true });
  writeFileSync(path.join(w, 'apps', 'lyra', 'music.db'), 'old db');
  writeFileSync(path.join(w, 'apps', 'chronos', 'entries.json.snapshot'), 'snap');
  g(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  g(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'data');
  g(w, 'push', '-q', 'origin', 'HEAD:main');
  const now = clock('2026-12-07T10:00:00');
  const home = createDataHome({ dir: path.join(root, 'clone'), repo: bare, stateFile: path.join(root, 'state.json'), now });
  await home.init();
  assert.equal(readFileSync(path.join(home.dir, 'apps', 'lyra', 'music.db'), 'utf8'), 'old db');
  assert.equal(readFileSync(path.join(home.dir, 'apps', 'chronos', 'entries.json'), 'utf8'), 'snap');
  await home.save('settled');
  const files = g(bare, 'ls-tree', '-r', '--name-only', 'main').split('\n');
  assert.ok(!files.includes('apps/lyra/music.db'));
  assert.ok(files.includes('.gitignore'));

  // Another repo's history (brain, rewritten into apps/mnemo) merged in by Atlas.
  const other = path.join(root, 'other');
  execFileSync('git', ['init', '-q', '-b', 'main', other]);
  mkdirSync(path.join(other, 'apps', 'mnemo'), { recursive: true });
  writeFileSync(path.join(other, 'apps', 'mnemo', 'AGENTS.md'), '# brain');
  g(other, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  g(other, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'brain 1');
  await assert.rejects(home.mergeFrom(other, 'main', 'mnemo')); // unrelated histories: refused, nothing changed
  assert.equal(g(bare, 'log', '-1', '--format=%s', 'main'), 'settled');
});

test('checkpoint checks indexed content after Git conversion and retains the last safe version', async t => {
  const {root,bare} = remote();
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const dir = path.join(root,'clone');
  const home = createDataHome({dir,repo:bare,stateFile:path.join(root,'state.json')});
  await home.init();
  const file = path.join(dir,'README.md');
  // UTF-16 on disk becomes plain UTF-8 in the index.
  writeFileSync(path.join(dir,'.git/info/attributes'),'README.md working-tree-encoding=UTF-16LE\n');
  writeFileSync(file,'sk-proj-' + 'x'.repeat(48),'utf16le');
  writeFileSync(path.join(dir,'safe.txt'),'still published');
  await home.save('converted file');
  assert.equal(g(bare,'show','main:README.md'),'# data-project-atlas');
  assert.equal(g(bare,'show','main:safe.txt'),'still published');
  assert.equal(home.status.guard.blocked[0].path,'README.md');
  assert.ok(readFileSync(file,'utf16le').startsWith('sk-proj-'));
});

test('restart accepts Lyra publications without disturbing pending work or the live database', async t => {
  const {root,bare} = remote();
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const dir = path.join(root,'clone');
  const options = {dir,repo:bare,stateFile:path.join(root,'state.json'),device:'laptop'};
  const home = createDataHome(options);
  await home.init();
  const notes = path.join(home.folderFor('chronos'),'entries.json');
  writeFileSync(notes,'[1]');
  await home.tick();
  writeFileSync(notes,'[2]');
  const live = path.join(home.folderFor('lyra'),'music.db');
  writeFileSync(live,'unpublished local bytes');
  const capture = path.join(root,'capture.db');
  const db = new sqlite.DatabaseSync(capture);
  db.exec('CREATE TABLE kv(key,value)');
  db.close();
  const record = await home.publication.bootstrap({app:'lyra',owner:'laptop',file:capture});
  const restarted = createDataHome(options);
  await restarted.init();
  assert.equal(restarted.status.error,null);
  assert.equal(g(dir,'rev-parse','HEAD'),g(bare,'rev-parse','main'));
  assert.equal(g(dir,'show',':apps/chronos/entries.json'),'[1]');
  assert.equal(readFileSync(notes,'utf8'),'[2]');
  assert.equal(readFileSync(live,'utf8'),'unpublished local bytes');
  await restarted.tick();
  assert.equal(restarted.status.error,null);
  assert.equal(g(bare,'show','checkpoint:apps/chronos/entries.json'),'[2]');
  assert.equal(g(bare,'rev-parse','checkpoint:apps/lyra/music.db'),record.snapshot);
});

test('restart with unrelated remote edits protects the previous checkpoint and reports the conflict', async t => {
  const {root,bare} = remote();
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const dir = path.join(root,'clone');
  const options = {dir,repo:bare,stateFile:path.join(root,'state.json')};
  const home = createDataHome(options);
  await home.init();
  await home.tick();
  const cp = g(bare,'rev-parse','checkpoint');
  const other = path.join(root,'w');
  writeFileSync(path.join(other,'README.md'),'remote');
  g(other,'-c','user.name=t','-c','user.email=t@t','commit','-qam','manual');
  g(other,'push','-q','origin','main');
  writeFileSync(path.join(dir,'README.md'),'local');
  const restarted = createDataHome(options);
  await restarted.init();
  assert.match(restarted.status.error,/GitHub/);
  await restarted.tick();
  assert.equal(g(bare,'rev-parse','checkpoint'),cp);
  assert.equal(g(bare,'show','main:README.md'),'remote');
  assert.equal(readFileSync(path.join(dir,'README.md'),'utf8'),'local');
  assert.match(restarted.status.error,/Could not reconcile GitHub data[\s\S]*README\.md/);
});

test('vault publication reconciles unpublished Atlas data, a remote guide and a newer Lyra snapshot', async t => {
  const {root,bare} = remote();
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const dir = path.join(root,'home');
  const home = createDataHome({dir,repo:bare,stateFile:path.join(root,'state.json')});
  await home.init();
  const localFile = path.join(home.folderFor('chronos'),'entries.json');
  writeFileSync(localFile,'[1]');
  g(dir,'remote','set-url','origin',path.join(root,'offline'));
  await home.save('Unpublished Atlas data');
  const local = g(dir,'rev-parse','HEAD');
  g(dir,'remote','set-url','origin',bare);
  const liveDatabase = path.join(home.folderFor('lyra'),'music.db');
  writeFileSync(liveDatabase,'live bytes');
  const other = path.join(root,'w');
  mkdirSync(path.join(other,'apps','athena'),{recursive:true});
  mkdirSync(path.join(other,'apps','lyra'),{recursive:true});
  mkdirSync(path.join(other,'atlas','ownership'),{recursive:true});
  writeFileSync(path.join(other,'apps','athena','AGENT.md'),'Updated guide');
  writeFileSync(path.join(other,'apps','lyra','music.db'),'published bytes');
  writeFileSync(path.join(other,'atlas','ownership','lyra.json'),'{}');
  g(other,'add','.');
  g(other,'-c','user.name=t','-c','user.email=t@t','commit','-qm','Guide and Lyra advance');
  g(other,'push','-q','origin','main');
  const vault = path.join(root,'mnemo');
  g(root,'clone','-q',bare,vault);
  mkdirSync(path.join(vault,'apps','mnemo'),{recursive:true});
  writeFileSync(path.join(vault,'apps','mnemo','Note.md'),'Brain update');
  g(vault,'add','.');
  g(vault,'-c','user.name=t','-c','user.email=t@t','commit','-qm','Brain update');
  const update = g(vault,'rev-parse','HEAD');
  const published = await home.mergeFrom(vault,'main','Brain update');
  assert.equal(published,g(bare,'rev-parse','main'));
  for (const commit of [local,update]) g(bare,'merge-base','--is-ancestor',commit,'main');
  assert.equal(g(bare,'show','main:apps/athena/AGENT.md'),'Updated guide');
  assert.equal(g(bare,'show','main:apps/chronos/entries.json'),'[1]');
  assert.equal(g(bare,'show','main:apps/lyra/music.db'),'published bytes');
  assert.equal(g(bare,'show','main:apps/mnemo/Note.md'),'Brain update');
  assert.equal(readFileSync(liveDatabase,'utf8'),'live bytes');
  assert.equal(home.status.error,null);
  assert.equal(await home.mergeFrom(vault,'main','Brain update'),null);
  assert.equal(g(bare,'rev-parse','main'),published);
});

test('workspace migration publishes durable before/after, retains guides, handles moves and cannot clobber manual edits',async t=>{
  const {root,bare}=remote();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'home'),stateFile=path.join(root,'state.json');
  const home=createDataHome({dir,repo:bare,stateFile,layout:true});
  await home.init();
  const app=home.folderFor('athena');
  mkdirSync(path.join(app,'trees'));
  const tree=path.join(app,'trees/gtd.json');
  const project={type:'project',id:'p',title:'Pilot',parent:null,state:'active'};
  const wait={type:'waiting-for',id:'w',title:'Signed form',parent:null,state:'waiting',details:{waitingOn:'[[Pilot]]'}};
  const action={type:'next-action',id:'a',title:'Plan',parent:'p',state:'active'};
  const save=()=>writeFileSync(tree,JSON.stringify({revision:2,nodes:[project,action,wait]}));
  save();
  const guide=path.join(app,'AGENT.md');
  writeFileSync(guide,'custom guide');
  await home.tick();
  assert.ok(home.status.layout.after,home.status.layout.error);
  const old='apps/athena/trees/GTD/Pilot/Signed form.wait';
  assert.equal(JSON.parse(g(bare,'show','main:'+old)).parent,'p');
  assert.equal(g(bare,'show','main^:apps/athena/trees/gtd.json'),readFileSync(tree,'utf8'));
  assert.equal(g(bare,'ls-tree','main^','--',old),'');
  const canonical='apps/athena/Agent/AGENT.md';
  assert.equal(g(bare,'show','main:'+canonical),'custom guide');
  assert.equal(g(bare,'ls-tree','main','--','apps/athena/AGENT.md'),'');
  assert.equal(await home.tick(),'same');
  // An existing layout must run the same migration for an app added later.
  const hestia=home.folderFor('hestia');
  writeFileSync(path.join(hestia,'AGENT.md'),'custom Hestia instructions');
  await home.tick();
  assert.equal(g(bare,'show','main^:apps/hestia/AGENT.md'),'custom Hestia instructions');
  assert.equal(g(bare,'show','main:apps/hestia/Agent/AGENT.md'),'custom Hestia instructions');
  writeFileSync(path.join(dir,canonical),'updated guide');
  project.title='Second';
  wait.parent='p';
  save();
  await home.save('rename project');
  assert.equal(g(bare,'show','main:'+canonical),'updated guide');
  assert.equal(g(bare,'ls-tree','main','--',old),'');
  const moved=old.replace('Pilot','Second');
  assert.equal(JSON.parse(g(bare,'show','main:'+moved)).id,'w');
  writeFileSync(path.join(dir,moved),'manual change');
  await home.tick();
  assert.match(home.status.layout.error,/conflicts/);
  assert.equal(readFileSync(path.join(dir,moved),'utf8'),'manual change');
  assert.equal(g(bare,'show','checkpoint:'+moved),'manual change');
});

test('migration remains pending until remote backup succeeds',async t=>{
  const {root,bare}=remote();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'home');
  const home=createDataHome({dir,repo:bare,stateFile:path.join(root,'state.json'),layout:true});
  await home.init();
  writeFileSync(path.join(home.folderFor('chronos'),'calendar.json'),JSON.stringify({format:2,entries:[
    {id:'a',start:'2026-09-11',title:'A',ownership:'private'},
    {id:'b',start:'2026-09-11',title:'A',ownership:'private'}]}));
  g(dir,'remote','set-url','origin',path.join(root,'missing'));
  await home.tick();
  assert.ok(home.status.layout.error);
  assert.ok(!existsSync(path.join(dir,'apps/chronos/Calendars')));
  g(dir,'remote','set-url','origin',bare);
  await home.tick();
  await home.tick();
  assert.equal(home.status.layout.error,undefined);
  assert.equal(g(bare,'ls-tree','-r','--name-only','main','--','apps/chronos/Calendars').split('\n').length,2);
});

test('standalone media setup creates no workspace migration commits',async t=>{
  const {root,bare}=remote();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const home=createDataHome({dir:path.join(root,'home'),repo:bare,stateFile:path.join(root,'state.json'),layout:true});
  await home.init();
  writeFileSync(path.join(home.folderFor('atlas'),'registry.json'),'{}');
  await home.tick();
  assert.equal(count(bare),1);
  assert.equal(home.status.layout,undefined);
});
