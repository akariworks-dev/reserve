import { verifyStorage } from '@akariworks/reserve-testing'
import { catalog } from './fixtures.js'
import type { CommandRecord, Storage, Transaction } from '@akariworks/reserve/storage'
import assert from 'node:assert/strict'

// Use a fresh independent scope. A retained method must never run on a
// pooled connection or mutate a draft that has already become live state.
async function verifyTransactionLifetime(storage: Storage) {
  for (const outcome of ['commit', 'rollback']) {
    const key: [string, string] = ['owner', outcome]
    const row: CommandRecord = { intent: 'create', receipt: { id: 'late', revision: 1, status: 'pending', expiresAt: null } }
    let record!: Transaction['record']
    let command!: Transaction['command']
    let lock!: Transaction['lock']
    const work = storage.transaction(async tx => {
      record = tx.record
      command = tx.command
      lock = tx.lock
      await lock([], [])
      await tx.record(...key, row)
      assert.deepEqual(await tx.command(...key), row)
      if (outcome === 'rollback') throw Error('abort')
    })
    if (outcome === 'commit') await work
    else await assert.rejects(work, /abort/)
    const late: [string, string] = ['owner', 'late-' + outcome]
    const lost = { code: 'transaction_lost', status: 503 }
    await assert.rejects(record(...late, row), lost)
    await assert.rejects(command(...key), lost)
    await assert.rejects(lock([], []), lost)
    await storage.transaction(async next => {
      // A new transaction on the same store must never revive the old handle.
      await assert.rejects(record(...late, row), lost)
      await assert.rejects(command(...key), lost)
      assert.equal(await next.command(...late), undefined)
      assert.deepEqual(await next.command(...key), outcome === 'commit' ? row : undefined)
    })
  }
}

// Both journals are append-only. A rejected insert must also roll back
// earlier writes in the same transaction, leaving the original replay intact.
async function verifyJournalConflicts(storage: Storage) {
  const row: CommandRecord = {
    intent: 'create', receipt: { id: 'first', revision: 1, status: 'pending', expiresAt: null },
  }
  const event = { ...row.receipt, principal: 'owner', eventId: 'original', action: 'create', occurredAt: 1 }
  await storage.transaction(async tx => {
    await tx.record('owner', 'original', row)
    await tx.enqueue(event)
  })
  for (const journal of ['command', 'event']) {
    await assert.rejects(storage.transaction(async tx => {
      await tx.record('owner', journal, row)
      if (journal === 'command') await tx.record('owner', 'original', { ...row, intent: 'cancel' })
      else await tx.enqueue({ ...event, id: 'second' })
    }), journal)
    await storage.transaction(async tx => {
      assert.equal(await tx.command('owner', journal), undefined)
      assert.deepEqual(await tx.command('owner', 'original'), row)
      assert.deepEqual(await tx.event('original'), event)
    })
  }
}

async function verifyCatalogConflicts(store: Storage) {
  const seed = catalog()
  for (const kind of ['services', 'resources'] as const) {
    const row = seed[kind][0]
    await store.transaction(tx => tx.insertCatalog(kind, row))
    const before = await store[kind]([row.id])
    assert.equal(before.size, 1)
    for (const operation of ['insert', 'update']) {
      const id = 'rollback-' + operation
      await assert.rejects(store.transaction(async tx => {
        await tx.insertCatalog(kind, { ...row, id })
        if (operation === 'insert') await tx.insertCatalog(kind, row)
        else await tx.updateCatalog(kind, { ...row, id: 'absent' })
      }), { code: 'catalog_changed', status: 409 })
      assert.deepEqual(await store[kind]([row.id, id, 'absent']), before)
    }
  }
}

// Each case gets a fresh scope. Keep driver faults and host ownership local.
export const storageChecks = [
  ['transaction lifetime', verifyTransactionLifetime],
  ['journal conflicts', verifyJournalConflicts],
  ['catalog conflicts', verifyCatalogConflicts],
  ['storage contract', verifyStorage],
] as const
