import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, rmSync, statSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMirror, excludeMatcher, listSource, DEFAULT_EXCLUDES } from '../mirror.mjs';

const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const put = (root, rel, text) => { const f = path.join(root, ...rel.split('/')); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); return f; };
const files = (root) => {
  const out = [];
  const walk = (d, rel) => { for (const e of readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else out.push(r); } };
  if (existsSync(root)) walk(root, '');
  return out.sort();
};
// Everything in a folder, .git included, with sizes and times: proof that nothing was written there.
const fingerprint = (root) => {
  const out = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { const s = statSync(p); out.push(`${path.relative(root, p)}:${s.size}:${s.mtimeMs}`); } } };
  walk(root);
  return out.sort().join('\n');
};

// A Hestia-like data folder: a git clone with its own .gitignore, some files committed, some not.
function source() {
  const root = mkdtempSync(path.join(tmpdir(), 'atlas-mirror-'));
  const src = path.join(root, 'app-ai');
  mkdirSync(src);
  g(src, 'init', '-q', '-b', 'main');
  put(src, '.gitignore', 'config.json\n/repos/\n/threads/*/work/\n');
  put(src, 'state.json', '{"a":1}');
  put(src, 'threads/t1/messages.jsonl', '{"m":1}\n');
  put(src, 'threads/t1/work/scratch.py', 'print(1)'); // ignored by the source's rules
  put(src, 'config.json', '{"secret":"x"}'); // ignored
  put(src, 'repos/r/README.md', 'a clone'); // ignored
  put(src, 'codekit-data/mirrors/game.git/HEAD', 'ref'); // excluded by the mirror
  put(src, 'codekit-data/shelf.json', '{}');
  put(src, 'startup.txt', 'log'); // excluded
  g(src, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', 'state.json', '.gitignore');
  g(src, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'old');
  put(src, 'drafts/d1.md', 'untracked but data'); // untracked: still copied (-o)
  return { root, src, to: path.join(root, 'home', 'apps', 'hestia') };
}

test('excludes: a folder, a path with *, a file name anywhere', () => {
  const ex = excludeMatcher(['codekit-data/mirrors/', 'threads/*/versions/', '*.log', 'startup.txt']);
  assert.equal(ex('codekit-data/mirrors/game.git/HEAD'), true);
  assert.equal(ex('codekit-data/shelf.json'), false);
  assert.equal(ex('threads/t1/versions/v1__a.pdf'), true);
  assert.equal(ex('threads/t1/artifacts/a.pdf'), false);
  assert.equal(ex('codekit-data/logs/x/main.log'), true);
  assert.equal(ex('startup.txt'), true);
  assert.equal(ex('startup.txt.bak'), false);
  assert.ok(DEFAULT_EXCLUDES.hestia.includes('codekit-data/mirrors/'));
});

test("a pass copies what the source's own rules and the excludes let through, and nothing else", async () => {
  const { src, to } = source();
  const listed = await listSource(src);
  assert.ok(listed.includes('drafts/d1.md') && listed.includes('state.json') && !listed.includes('config.json') && !listed.some((f) => f.startsWith('repos/') || f.includes('/work/')));
  const m = createMirror({ app: 'hestia', from: src, to });
  const before = fingerprint(src);
  const r = await m.pass();
  assert.equal(fingerprint(src), before, 'the source is never written: not a file, not git\'s index');
  assert.deepEqual(files(to), ['.gitignore', 'codekit-data/shelf.json', 'drafts/d1.md', 'state.json', 'threads/t1/messages.jsonl']);
  assert.equal(r.copied, 5);
  assert.equal(readFileSync(path.join(to, 'threads', 't1', 'messages.jsonl'), 'utf8'), '{"m":1}\n');
  assert.equal(m.status.error, null);
  assert.equal(m.status.files, 5);

  // Nothing changed: nothing copied again.
  assert.equal((await m.pass()).copied, 0);
  // A changed file is copied again, alone.
  put(src, 'state.json', '{"a":2}');
  assert.equal((await m.pass()).copied, 1);
  assert.equal(readFileSync(path.join(to, 'state.json'), 'utf8'), '{"a":2}');
  const base = fingerprint(src);
  await m.pass();
  assert.equal(fingerprint(src), base);
});

test('files gone from the source, or excluded later, leave the copy; empty folders go with them', async () => {
  const { src, to } = source();
  await createMirror({ app: 'hestia', from: src, to }).pass();
  rmSync(path.join(src, 'threads', 't1'), { recursive: true });
  put(to, 'stale.json.atlas-mirror.tmp', 'half'); // left by a pass that was cut off
  const r = await createMirror({ app: 'hestia', from: src, to }).pass();
  assert.ok(!existsSync(path.join(to, 'threads')));
  assert.ok(!existsSync(path.join(to, 'stale.json.atlas-mirror.tmp')));
  assert.equal(r.deleted, 2);
  // Excluding a folder later takes it out of the copy.
  await createMirror({ app: 'hestia', from: src, to, exclude: ['codekit-data/'] }).pass();
  assert.ok(!existsSync(path.join(to, 'codekit-data')));
  assert.ok(existsSync(path.join(to, 'state.json')));
});

test('a file over the size limit is skipped and named; a missing source deletes nothing', async () => {
  const { root, src, to } = source();
  put(src, 'threads/t1/big.mp4', 'x'.repeat(2000));
  const m = createMirror({ app: 'hestia', from: src, to, maxBytes: 1000 });
  await m.pass();
  assert.deepEqual(m.status.skipped, ['threads/t1/big.mp4']);
  assert.ok(!existsSync(path.join(to, 'threads', 't1', 'big.mp4')));

  const gone = createMirror({ app: 'hestia', from: path.join(root, 'nowhere'), to });
  await assert.rejects(gone.pass(), /not there/);
  assert.match(gone.status.error, /not there/);
  assert.ok(existsSync(path.join(to, 'state.json')), 'the copy is kept');
  // The copy may never sit inside its source (or the other way round).
  await assert.rejects(createMirror({ app: 'hestia', from: src, to: path.join(src, 'copy') }).pass(), /overlap/);
});

test('a folder that is not a git repo is copied whole, minus the excludes', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'atlas-mirror-plain-'));
  const src = path.join(root, 'src');
  put(src, 'a.json', '1');
  put(src, 'logs/x.log', 'l');
  const f = put(src, 'b/c.json', '2');
  utimesSync(f, new Date('2026-12-01T10:00:00Z'), new Date('2026-12-01T10:00:00Z'));
  const to = path.join(root, 'to');
  await createMirror({ app: 'plain', from: src, to, exclude: ['*.log'] }).pass();
  assert.deepEqual(files(to), ['a.json', 'b/c.json']);
  assert.equal(statSync(path.join(to, 'b', 'c.json')).mtimeMs, statSync(f).mtimeMs, 'the copy keeps the source\'s time');
});

test("Hestia's personal documents are never mirrored: uploads, PDFs, images, password exports", async () => {
  const { src, to } = source();
  put(src, 'threads/t1/uploads/Lebenslauf.pdf', 'x');
  put(src, 'threads/t1/uploads/Chrome Passwords.csv', 'x');
  put(src, 'threads/t1/versions/v1__Formblatt.pdf', 'x');
  put(src, 'threads/t1/artifacts/Scan.jpeg', 'x');
  put(src, 'threads/t1/artifacts/Mail an X.md', 'text');
  put(src, 'threads/t1/messages.jsonl', '{}');
  const m = createMirror({ app: 'hestia', from: src, to });
  await m.pass();
  assert.ok(existsSync(path.join(to, 'threads', 't1', 'artifacts', 'Mail an X.md')));
  assert.ok(existsSync(path.join(to, 'threads', 't1', 'messages.jsonl')));
  for (const f of ['uploads/Lebenslauf.pdf', 'uploads/Chrome Passwords.csv', 'versions/v1__Formblatt.pdf', 'artifacts/Scan.jpeg']) assert.ok(!existsSync(path.join(to, 'threads', 't1', f)), f);
});

test('paired backups follow ownership and copy only contract files, preserving old local-only history', async t => {
  const {contractFor} = await import('../transfer-contracts.mjs');
  const root = mkdtempSync(path.join(tmpdir(),'atlas-portable-mirror-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const from = path.join(root,'runtime'), to = path.join(root,'checkpoint');
  let here = false;
  const mirror = createMirror({app:'hermes',from,to,portable:contractFor('hermes'),enabled:()=>here});
  put(from,'messages.json','current');
  put(from,'whatsapp-auth/creds.json','private');
  put(from,'inspector-exchanges.json','private');
  put(from,'inbox-feed/1.json','data');
  put(to,'messages.json','old');
  put(to,'local-history.json','keep');
  assert.equal((await mirror.pass()).paused,true);
  assert.equal(readFileSync(path.join(to,'messages.json'),'utf8'),'old');
  here = true;
  await mirror.pass();
  assert.deepEqual(files(to),['inbox-feed/1.json','local-history.json','messages.json']);
  assert.equal(readFileSync(path.join(to,'messages.json'),'utf8'),'current');
  const hestia = createMirror({app:'hestia',from,to,portable:contractFor('hestia')});
  put(from,'config.json','private');
  put(from,'threads/item/messages.jsonl','history');
  put(from,'threads/item/uploads/scan.txt','private');
  await hestia.pass();
  assert.deepEqual(files(to),['inbox-feed/1.json','local-history.json','messages.json','threads/item/messages.jsonl']);
});

test('a stale private app profile never overwrites the editable workspace guide',async t=>{
  const root=mkdtempSync(path.join(tmpdir(),'atlas-guide-mirror-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const from=path.join(root,'profile'),to=path.join(root,'workspace');
  put(from,'AGENT.md','outdated profile copy');
  put(from,'Agent/AGENT.md','outdated entry');
  put(from,'Agent/Topic/Details.md','outdated details');
  put(from,'Agent/New.md','seed');
  put(from,'state.json','{}');
  put(to,'AGENT.md','latest workspace instructions');
  put(to,'Agent/AGENT.md','current entry');
  put(to,'Agent/Topic/Details.md','current details');
  put(to,'Agent/Local.md','workspace only');
  put(from,'trees/GTD/AGENT.md','old');
  put(to,'trees/GTD/AGENT.md','new');
  put(from,'trees/Board/AGENT.md','seed');
  put(to,'trees/Other/AGENT.md','local');
  await createMirror({app:'athena',from,to}).pass();
  assert.equal(readFileSync(path.join(to,'trees/GTD/AGENT.md'),'utf8'),'new');
  assert.equal(readFileSync(path.join(to,'trees/Board/AGENT.md'),'utf8'),'seed');
  assert.equal(readFileSync(path.join(to,'trees/Other/AGENT.md'),'utf8'),'local');
  assert.equal(readFileSync(path.join(to,'AGENT.md'),'utf8'),'latest workspace instructions');
  assert.equal(readFileSync(path.join(to,'Agent/AGENT.md'),'utf8'),'current entry');
  assert.equal(readFileSync(path.join(to,'Agent/Topic/Details.md'),'utf8'),'current details');
  assert.equal(readFileSync(path.join(to,'Agent/Local.md'),'utf8'),'workspace only');
  assert.equal(readFileSync(path.join(to,'Agent/New.md'),'utf8'),'seed');
  assert.equal(readFileSync(path.join(to,'state.json'),'utf8'),'{}');
});
