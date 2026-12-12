import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { transfer } from '../filing.mjs'
import { openStore } from '../store.mjs'

test('resuming a Hestia upload after a move and edit keeps the receipt tied to the original revision', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'ktesios-filing-'))
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const folder = path.join(temp, 'files')
  const data = path.join(temp, 'state')
  await fs.mkdir(folder)
  const store = await openStore(data)
  await store.configure(folder)

  const original = Buffer.from('original proposal')
  const hash = createHash('sha256').update(original).digest('hex')
  const job = { threadId: 'proposal', file: { id: randomUUID(), device: 'laptop', name: 'draft.txt', hash } }
  let saved
  const persist = async state => { saved = structuredClone(state) }
  await assert.rejects(transfer(job, store, persist, async (_, action) => {
    if (action === 'fetch') return original
    assert.equal(action, 'locate')
    throw Error('Hestia offline')
  }), /Hestia offline/)

  const receipt = saved.receipt
  const destination = 'Customers/Example/Proposal.txt'
  await store.rename(receipt.fileId, destination)
  await fs.writeFile(path.join(folder, destination), 'revised proposal')
  const restarted = await openStore(data)
  await restarted.scan()
  const actions = []
  await transfer(saved, restarted, persist, async (_, action, request) => {
    actions.push(action)
    assert.deepEqual(request.receipt, receipt)
  })

  assert.deepEqual(actions, ['locate', 'cleanup'])
  assert.equal(saved.done, true)
  assert.deepEqual((await restarted.list()).files.map(file => file.path), [destination])
  assert.deepEqual(await restarted.read(receipt.fileId, receipt.revision), original)
  assert.equal(String(await restarted.read(receipt.fileId)), 'revised proposal')
})
