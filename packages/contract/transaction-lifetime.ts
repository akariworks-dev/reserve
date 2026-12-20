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
