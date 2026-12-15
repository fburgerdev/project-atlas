import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

const flock = process.platform === 'linux' && existsSync('/usr/bin/flock')
const { DatabaseSync } = await import('node:sqlite').catch(error => {
  if (!flock || error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error
  return {}
})

// Linux runners can have different Node versions. All use the same OS
// lock. flock(1) takes it on the inherited descriptor, so it remains held
// by this process until close, even after the helper exits. Keep the SQLite
// lock as well where available for compatibility with existing writers.
async function writerLock(dir, lockPath) {
  let handle, db
  async function close() {
    try { db?.close() } finally { await handle?.close() }
  }
  try {
    if (flock) {
      handle = await fs.open(path.join(dir,'writer.lock'), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
      if (!(await handle.stat()).isFile()) throw Error('Invalid writer lock')
      const child = spawn('/usr/bin/flock',['-w','10','3'],{stdio:['ignore','ignore','ignore',handle.fd]})
      const [code] = await once(child,'exit')
      if (code !== 0) throw Error('Ktesios writer lock unavailable')
    }
    if (DatabaseSync) {
      db = new DatabaseSync(lockPath)
      db.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE')
    }
    return close
  } catch (error) {
    await close()
    throw error
  }
}

const marker = '.ktesios-root'
const queues = new Map()
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const stat = p => fs.lstat(p, { bigint: true }).catch(e => {
  if (e.code === 'ENOENT') return null
  throw e
})
const identity = s => String(s.dev) + '/' + String(s.ino)
const inside = (a, b) => {
  const rel = path.relative(a, b)
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))
}

function clean(p) {
  if (typeof p !== 'string') throw Error('Expected a relative file path')
  const parts = p.replaceAll('\\', '/').split('/')
  for (const part of parts) {
    if (!part || /[<>:"|?*\x00-\x1f]|[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part) ||
        /^(\.git$|\.ktesios-)/i.test(part)) throw Error('Unsafe or reserved path')
  }
  return parts.join('/')
}

async function checkAncestors(p, rejectGit = true) {
  const parent = path.dirname(p)
  if (parent !== p) await checkAncestors(parent, rejectGit)
  const s = await stat(p)
  if (s && !s.isDirectory()) throw Error('Expected a directory without symlinks')
  if (s && rejectGit && await stat(path.join(p, '.git'))) throw Error('Choose a folder outside git')
}

async function atomic(p, bytes) {
  const temp = p + '.' + randomUUID()
  try {
    await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush: true })
    await fs.rename(temp, p)
  } finally { await fs.rm(temp, { force: true }) }
}

function expose(f) {
  return { id: f.id, path: f.path, revision: f.revision, deleted: f.deleted,
    ...(f.upload && {upload:true, trashedAt:f.trashedAt, purged:f.purged}),
    versions: f.versions.map(({ revision, at, size }) => ({ revision, at, size })) }
}

export async function openStore(dataDir) {
  const requested = path.resolve(dataDir)
  await checkAncestors(requested)
  await fs.mkdir(requested, { recursive: true, mode: 0o700 })
  const dir = await fs.realpath(requested)
  const blobs = path.join(dir, 'blobs')
  await checkAncestors(blobs)
  await fs.mkdir(blobs, { recursive: true, mode: 0o700 })
  const catalogue = path.join(dir, 'catalogue.json')
  let state
  const persist = () => atomic(catalogue, JSON.stringify(state))
  const disk = rel => path.join(state.folder, rel)
  const file = id => {
    const f = state.files.find(f => f.id === id)
    if (!f) throw Error('Unknown file')
    return f
  }
  const version = (f, rev = f.revision) => {
    const v = f.versions.find(v => v.revision === rev)
    if (!v) throw Error('Unknown revision')
    return v
  }
  async function bytes(v) {
    const p = path.join(blobs, v.hash)
    if (!(await stat(p))?.isFile()) throw Error('Missing version blob')
    const b = await fs.readFile(p)
    if (digest(b) !== v.hash) throw Error('Damaged version blob')
    return b
  }
  async function append(f, b) {
    const hash = digest(b)
    const p = path.join(blobs, hash)
    if (!await stat(p)) await atomic(p, b)
    else await bytes({ hash })
    f.revision = randomUUID()
    f.versions.push({ revision: f.revision, at: new Date().toISOString(), size: b.length, hash })
  }
  async function available() {
    if (!state.folder) return false
    try {
      await checkAncestors(state.folder)
      const s = await stat(state.folder)
      if (state.initializing && s?.isDirectory() && identity(s) === state.root) {
        if (!await stat(disk(marker))) {
          await fs.writeFile(disk(marker), state.token, { flag: 'wx', mode: 0o600 })
        }
        if ((await stat(disk(marker)))?.isFile() && await fs.readFile(disk(marker), 'utf8') === state.token) {
          delete state.initializing
          await persist()
        }
      }
      return s?.isDirectory() && identity(s) === state.root &&
        (await stat(disk(marker)))?.isFile() && await fs.readFile(disk(marker), 'utf8') === state.token
    } catch { return false }
  }
  async function requireRoot() {
    if (!await available()) throw Error('Storage folder unavailable')
  }
  // Remember each directory identity. A missing or replaced mount can expose a
  // perfectly readable, empty directory on the parent volume.
  async function parentReady(rel, create = false) {
    await requireRoot()
    let prefix = ''
    for (const part of rel.split('/').slice(0, -1)) {
      prefix += (prefix ? '/' : '') + part
      const key = '/' + prefix
      let s = await stat(disk(prefix))
      if (!s && !state.dirs[key] && create) {
        await fs.mkdir(disk(prefix), { mode: 0o700 })
        s = await stat(disk(prefix))
      }
      if (!s?.isDirectory() || (state.dirs[key] && state.dirs[key] !== identity(s)))
        throw Error('Parent folder unavailable')
      state.dirs[key] = identity(s)
    }
  }
  const makeFile = rel => ({ id: randomUUID(), path: rel, deleted: false, versions: [] })
  async function snapshot(rel) {
    const p = disk(rel)
    const before = await stat(p)
    if (!before) return null
    if (!before.isFile()) throw Error('Expected an ordinary file')
    const h = await fs.open(p, 'r')
    try {
      const current = await h.stat({ bigint: true })
      if (identity(current) !== identity(before)) throw Error('File changed during scan')
      const b = await h.readFile()
      const after = await stat(p)
      if (!after || identity(after) !== identity(before) || before.ctimeNs !== after.ctimeNs)
        throw Error('File changed during scan')
      return { b, key: identity(before) }
    } finally { await h.close() }
  }
  async function reconcile() {
    if (!await available()) return false
    await recover()
    const old = JSON.stringify(state)
    const active = new Map(state.files.filter(f => !f.deleted).map(f => [f.path, f]))
    async function walk(rel) {
      await parentReady(rel ? rel + '/_' : '_')
      const entries = await fs.readdir(disk(rel), { withFileTypes: true })
      for (const e of entries) {
        const name = rel ? rel + '/' + e.name : e.name
        try { if (clean(name) !== name) continue } catch { continue }
        if (e.isDirectory()) {
          const s = await stat(disk(name))
          if (!s?.isDirectory()) throw Error('Directory changed during scan')
          if (state.dirs['/' + name] && state.dirs['/' + name] !== identity(s)) continue
          await walk(name)
        } else if (e.isFile()) {
          await parentReady(name)
          const data = await snapshot(name)
          if (!data) throw Error('File changed during scan')
          let f = active.get(name)
          if (!f) { f = makeFile(name); state.files.push(f) }
          if (!f.revision || version(f).hash !== digest(data.b)) await append(f, data.b)
        }
      }
      const names = new Set(entries.map(e => e.name))
      for (const f of active.values()) {
        const i = f.path.lastIndexOf('/')
        if ((i < 0 ? '' : f.path.slice(0, i)) === rel && !names.has(f.path.slice(i + 1))) f.deleted = true
      }
      await parentReady(rel ? rel + '/_' : '_')
    }
    await walk('')
    if (JSON.stringify(state) !== old) await persist()
    return true
  }
  // Persist the intended catalogue change before publishing bytes. A staged
  // inode identifies our own completed write on replay, even after a crash.
  async function recover() {
    const op = state.pending
    if (!op) return
    const f = op.next
    await parentReady(f.path)
    const dest = disk(f.path)
    const staged = op.temp && disk(op.temp)
    if (op.from) await parentReady(op.from)
    const source = op.from && disk(op.from)
    const destStat = await stat(dest)
    const completed = destStat?.isFile() && identity(destStat) === op.key
    async function conflict() {
      if (staged) {
        const s = await stat(staged)
        if (s?.isFile() && identity(s) === op.key) await fs.unlink(staged)
      }
      delete state.pending
      await persist()
      throw Error('File changed during pending operation')
    }
    if (f.deleted) {
      if (destStat && !completed) await conflict()
      if (destStat) {
        if (digest((await snapshot(f.path)).b) !== version(f).hash) await conflict()
        await fs.unlink(dest)
      }
    } else {
      if (!completed) {
        const input = staged || source
        const s = await stat(input)
        if (!s?.isFile() || identity(s) !== op.key) await conflict()
        if (op.previous) {
          if (!destStat?.isFile()) await conflict()
          const prev = await snapshot(f.path)
          if (!prev || digest(prev.b) !== op.previous) await conflict()
          await fs.rename(staged, dest)
        } else {
          if (destStat) await conflict()
          try { await fs.link(input, dest) }
          catch (error) {
            if (['EEXIST', 'EXDEV', 'EPERM', 'EOPNOTSUPP', 'ENOTSUP'].includes(error.code)) {
              // No bytes were published. Leave both user paths as found.
              delete state.pending
              await persist()
              if (staged) await fs.unlink(staged)
            }
            throw error
          }
        }
      }
      if (source) {
        const s = await stat(source)
        if (s?.isFile() && identity(s) === op.key) await fs.unlink(source)
      }
      if (staged) {
        const s = await stat(staged)
        if (s?.isFile() && identity(s) === op.key) await fs.unlink(staged)
      }
    }
    if (op.purge) {
      // Replay is safe after either an unlink or a catalogue write.
      for (const {hash} of f.versions) {
        if (!state.files.some(other => other.id !== f.id && other.versions.some(v => v.hash === hash)))
          await fs.rm(path.join(blobs,hash), {force:true})
      }
      f.versions = []
      f.purged = true
    }
    const idx = state.files.findIndex(item => item.id === f.id)
    if (idx < 0) state.files.push(f)
    else state.files[idx] = f
    delete state.pending
    await persist()
  }
  async function publish(next, op) {
    state.pending = { next, ...op }
    await persist()
    await recover()
    return expose(next)
  }
  async function write(f, b, replace) {
    await parentReady(f.path, true)
    const prev = await snapshot(f.path)
    if (replace ? !prev || digest(prev.b) !== version(f).hash : prev) throw Error('File collision or external change')
    const temp = path.posix.join(path.posix.dirname(f.path), '.ktesios-' + randomUUID())
    const previous = replace && version(f).hash
    await append(f, b)
    f.deleted = false
    await fs.writeFile(disk(temp), b, { flag: 'wx', mode: 0o600, flush: true })
    return publish(f, { temp, previous, key: identity(await stat(disk(temp))) })
  }
  function run(fn) {
    return (...args) => {
      const pending = (queues.get(dir) || Promise.resolve()).then(async () => {
        await checkAncestors(blobs)
        const lockPath = path.join(dir, 'writer.sqlite')
        const lockStat = await stat(lockPath)
        if (lockStat && !lockStat.isFile()) throw Error('Invalid writer lock')
        const release = await writerLock(dir,lockPath)
        try {
          const s = await stat(catalogue)
          if (s && !s.isFile()) throw Error('Invalid catalogue')
          state = s ? JSON.parse(await fs.readFile(catalogue, 'utf8')) :
            { folder: null, files: [], dirs: {} }
          return await fn(...args)
        } finally { await release() }
      })
      const tail = pending.catch(() => {})
      queues.set(dir, tail)
      tail.then(() => { if (queues.get(dir) === tail) queues.delete(dir) })
      return pending
    }
  }
  const listing = async () => ({ available: Boolean(await reconcile()), folder: state.folder, files: state.files.map(expose) })
  const edit = fn => run(async (...args) => { if (!await reconcile()) throw Error('Storage folder unavailable'); return fn(...args) })
  return {
    configure: run(async folder => {
      if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw Error('Expected an absolute folder')
      folder = path.resolve(folder)
      if (state.folder === folder) return listing()
      if (state.folder) throw Error('This catalogue already has a working folder')
      if (inside(folder, dir) || inside(dir, folder)) throw Error('Separate data and working folders')
      await checkAncestors(folder)
      const s = await stat(folder)
      if (!s?.isDirectory()) throw Error('Choose an existing folder')
      state.folder = folder
      state.root = identity(s)
      state.token = randomUUID()
      if (await stat(disk(marker))) throw Error('Folder already belongs to a catalogue')
      state.initializing = true
      await persist()
      return listing()
    }),
    list: run(listing), scan: run(listing),
    read: run(async (id, rev) => {
      if (rev === undefined) await reconcile()
      const f = file(id)
      if (rev === undefined && f.deleted) throw Error('File is in trash')
      return bytes(version(f, rev))
    }),
    save: edit(async (name, b) => {
      const rel = clean(name)
      if (!Buffer.isBuffer(b)) throw Error('Expected a Buffer')
      const f = state.files.find(f => !f.deleted && f.path === rel)
      return write(f ? structuredClone(f) : makeFile(rel), b, Boolean(f))
    }),
    intake: edit(async (id, name, data) => {
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) || /[/\\\\]/.test(name)) throw Error('Invalid upload')
      const rel = clean('inbox/' + id + '/' + name)
      const existing = state.files.find(f => f.id === id)
      if (existing) {
        if (!existing.upload || existing.versions[0]?.hash !== digest(data)) throw Error('Upload ID conflict')
        return {...expose(existing), revision:existing.versions[0].revision}
      }
      return write({...makeFile(rel), id, upload:true}, data, false)
    }),
    purgeUpload: edit(async (id, expected) => {
      const f = structuredClone(file(id))
      if (f.purged) return expose(f)
      if (!f.upload || f.deleted || !f.path.startsWith('trash/') || !f.trashedAt ||
          Date.now() - f.trashedAt <= 30 * 86400000 || expected.revision !== f.revision ||
          expected.path !== f.path || expected.trashedAt !== f.trashedAt) throw Error('Upload changed or still recoverable')
      await parentReady(f.path)
      const src = await snapshot(f.path)
      if (!src || digest(src.b) !== version(f).hash) throw Error('Source changed')
      f.deleted = true
      return publish(f, {key:src.key, purge:true})
    }),
    rename: edit(async (id, name, expected) => {
      const f = structuredClone(file(id))
      if (f.deleted) throw Error('File is in trash')
      const rel = clean(name)
      if (expected && (expected.path !== f.path || expected.revision !== f.revision || expected.trashedAt !== f.trashedAt)) throw Error('Upload changed during review')
      if (rel === f.path) return expose(f)
      if (f.upload) {
        if (rel.startsWith('trash/')) f.trashedAt ||= Date.now()
        else delete f.trashedAt
      }
      await parentReady(rel, true)
      if (await stat(disk(rel))) throw Error('Destination exists')
      const from = f.path
      await parentReady(from)
      const src = await snapshot(from)
      if (!src || digest(src.b) !== version(f).hash) throw Error('Source changed')
      f.path = rel
      return publish(f, { from, key: src.key })
    }),
    trash: edit(async (id,expected) => {
      const f = structuredClone(file(id))
      if (expected && f.revision !== expected) throw Error('Changed since archive verification')
      if (f.deleted) return expose(f)
      await parentReady(f.path)
      const src = await snapshot(f.path)
      if (!src || digest(src.b) !== version(f).hash) throw Error('Source changed')
      f.deleted = true
      return publish(f, { key: src.key })
    }),
    restore: edit(async (id, rev) => {
      const f = structuredClone(file(id))
      return write(f, await bytes(version(f, rev)), !f.deleted)
    })
  }
}
