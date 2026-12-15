import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openStore } from '../store.mjs'
import { randomUUID } from 'node:crypto'
import { reviewUpload } from '../filing.mjs'

async function setup(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'ktesios-'))
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'files')
  const data = path.join(temp, 'private')
  await fs.mkdir(root)
  return { temp, root, data, store: await openStore(data) }
}

test('upload identity survives review, retry, trash and final review', async t => {
  const {root,store,data} = await setup(t)
  await store.configure(root)
  const id = randomUUID()
  const b = Buffer.from('one attachment')
  const uploaded = await store.intake(id,'note.txt',b)
  await reviewUpload(store,uploaded,{changed:true},async()=>({action:'discard'}))
  const [trashed] = (await store.list()).files
  assert.equal(trashed.path,'trash/'+id+'/note.txt')
  assert.equal((await store.intake(id,'note.txt',b)).revision,uploaded.revision)
  assert.deepEqual(await store.read(id,uploaded.revision),b)
  await assert.rejects(store.purgeUpload(id,trashed),/still recoverable/)
  t.mock.timers.enable({apis:['Date'],now:trashed.trashedAt+31*86400000})
  const kept = await store.save('kept.txt',b)
  await reviewUpload(store,trashed,null,async()=>({action:'discard'}))
  const reopened = await openStore(data)
  assert.equal((await reopened.list()).files.find(f=>f.id===id).purged,true)
  await assert.rejects(reopened.read(id,uploaded.revision))
  assert.deepEqual(await reopened.read(kept.id),b)
})

test('imports, saves, renames, trashes and restores a pinned original', async t => {
  const { root, data, store } = await setup(t)
  await fs.writeFile(path.join(root, 'a.txt'), 'original')
  const { files: [a] } = await store.configure(root)
  const b = await store.save('a.txt', Buffer.from('second'))
  assert.equal(b.id, a.id)
  assert.equal(b.versions.length, 2)
  await store.rename(a.id, 'nested/b.txt')
  await fs.writeFile(path.join(root, 'nested/b.txt'), 'external')
  const { files: [changed] } = await store.scan()
  assert.equal(changed.versions.length, 3)
  assert.equal(String(await store.read(a.id)), 'external')
  await store.trash(a.id)
  await assert.rejects(fs.access(path.join(root, 'nested/b.txt')))
  const reopened = await openStore(data)
  assert.equal(String(await reopened.read(a.id, a.revision)), 'original')
  const restored = await reopened.restore(a.id, a.revision)
  assert.equal(restored.versions.length, 4)
  assert.notEqual(restored.revision, a.revision)
  assert.equal(await fs.readFile(path.join(root, 'nested/b.txt'), 'utf8'), 'original')
  await fs.unlink(path.join(root, 'nested/b.txt'))
  assert.equal((await reopened.list()).files[0].deleted, true)
})

test('lost and replaced disk across restart, including a missing nested mount', async t => {
  const { root, data, store } = await setup(t)
  await store.configure(root)
  const f = await store.save('mount/a', Buffer.from('kept'))
  await fs.rename(root, root + '-offline')
  const reopened = await openStore(data)
  assert.equal((await reopened.scan()).available, false)
  await fs.mkdir(root)
  assert.equal((await reopened.configure(root)).available, false)
  await assert.rejects(reopened.save('mount/a', Buffer.from('oops')))
  assert.equal(String(await reopened.read(f.id, f.revision)), 'kept')
  assert.equal((await reopened.list()).files[0].deleted, false)
  await fs.rmdir(root)
  await fs.rename(root + '-offline', root)
  const mount = path.join(root, 'mount')
  await fs.rename(mount, root + '-mount')
  await fs.mkdir(mount)
  assert.equal((await reopened.scan()).files[0].deleted, false)
  await assert.rejects(reopened.save('mount/new', Buffer.alloc(0)))
  await fs.rmdir(mount)
  await fs.rename(root + '-mount', mount)
  await fs.unlink(path.join(mount, 'a'))
  assert.equal((await reopened.list()).files[0].deleted, true)
})

test('collisions preserve both histories and all destination bytes', async t => {
  const { store, root } = await setup(t)
  await store.configure(root)
  const a = await store.save('a', Buffer.from('a'))
  await store.save('b', Buffer.from('b'))
  await assert.rejects(store.rename(a.id, 'b'))
  await store.trash(a.id)
  await fs.writeFile(path.join(root, 'a'), 'external')
  await assert.rejects(store.restore(a.id))
  assert.equal(await fs.readFile(path.join(root, 'a'), 'utf8'), 'external')
  assert.equal(String(await store.read(a.id, a.revision)), 'a')
})

test('rejects unsafe paths, links and overlapping metadata', async t => {
  const { temp, root, data, store } = await setup(t)
  await assert.rejects(store.configure(temp))
  await assert.rejects(store.configure(data))
  await store.configure(root)
  for (const bad of ['../a', 'sub/../../a', '/a', 'C:\\a', '.git/config', '.ktesios-root']) {
    await assert.rejects(store.save(bad, Buffer.alloc(0)))
  }
  await fs.symlink(data, path.join(root, 'link'), 'junction')
  await assert.rejects(store.save('link/injected', Buffer.alloc(0)))
  assert.deepEqual((await store.scan()).files, [])
})

test('concurrent handles serialize writes without losing revisions', async t => {
  const { root, data, store } = await setup(t)
  await store.configure(root)
  const other = await openStore(data)
  const changes = await Promise.all([store.save('one', Buffer.from('a')), other.save('one', Buffer.from('b'))])
  assert.equal(changes[0].id, changes[1].id)
  assert.equal((await other.list()).files[0].versions.length, 2)
})

test('separate processes serialize updates to the catalogue', async t => {
  const { root, data, store } = await setup(t)
  await store.configure(root)
  const moduleUrl = new URL('../store.mjs', import.meta.url).href
  const program = 'const { openStore } = await import(process.argv[1]); ' +
    'const store = await openStore(process.argv[2]); await store.save("a", Buffer.from(process.argv[3]))'
  await Promise.all(['one', 'two', 'three'].map(value => promisify(execFile)(
    process.execPath, ['--input-type=module', '-e', program, moduleUrl, data, value]
  )))
  const { files } = await store.list()
  assert.equal(files.length, 1)
  assert.equal(files[0].versions.length, 3)
})

test('replays a rename interrupted after linking its destination', async t => {
  const { root, data, store } = await setup(t)
  await store.configure(root)
  const original = await store.save('old', Buffer.from('original'))
  const old = path.join(root, 'old')
  const dest = path.join(root, 'renamed')
  const s = await fs.lstat(old, { bigint: true })
  const catalogue = path.join(data, 'catalogue.json')
  const state = JSON.parse(await fs.readFile(catalogue, 'utf8'))
  state.pending = { next: { ...state.files[0], path: 'renamed' }, from: 'old', key: s.dev + '/' + s.ino }
  await fs.writeFile(catalogue, JSON.stringify(state))
  await fs.link(old, dest)
  const restarted = await openStore(data)
  assert.deepEqual((await restarted.scan()).files, [{ ...original, path: 'renamed' }])
  await assert.rejects(fs.access(old))
  assert.equal(await fs.readFile(dest, 'utf8'), 'original')
})
