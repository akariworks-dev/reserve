import type { CommandRecord, Storage, Transaction } from '@akariworks/reserve/storage'
import assert from 'node:assert/strict'

// Use a fresh independent scope. A retained method must never run on a
// pooled connection or mutate a draft that has already become live state.
export async function verifyTransactionLifetime(storage: Storage) {
  for (const outcome of ['commit', 'rollback']) {
    const key: [string, string] = ['owner', outcome]
    const row: CommandRecord = { intent: 'create', receipt: { id: 'late', revision: 1, status: 'pending', expiresAt: null } }
    let record!: Transaction['record']
    let command!: Transaction['command']
    const work = storage.transaction(async tx => {
      record = tx.record
      command = tx.command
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
export async function verifyJournalConflicts(storage: Storage) {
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
