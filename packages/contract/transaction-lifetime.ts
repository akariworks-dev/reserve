import type { CommandRecord, Storage, Transaction } from '@akariworks/reserve/storage'
import assert from 'node:assert/strict'

// Use a fresh independent scope. A retained method must never run on a
// pooled connection or mutate a draft that has already become live state.
export async function verifyTransactionLifetime(storage: Storage) {
  for (const outcome of ['commit', 'rollback']) {
    let record!: Transaction['record']
    let command!: Transaction['command']
    const work = storage.transaction(async tx => {
      record = tx.record
      command = tx.command
      if (outcome === 'rollback') throw Error('abort')
    })
    if (outcome === 'commit') await work
    else await assert.rejects(work, /abort/)
    const key: [string, string] = ['owner', outcome]
    const row: CommandRecord = { intent: 'create', receipt: { id: 'late', revision: 1, status: 'pending', expiresAt: null } }
    await assert.rejects(record(...key, row), { code: 'transaction_lost', status: 503 })
    await assert.rejects(command(...key), { code: 'transaction_lost', status: 503 })
    assert.equal(await storage.transaction(tx => tx.command(...key)), undefined)
  }
}
