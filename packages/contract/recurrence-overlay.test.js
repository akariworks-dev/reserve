import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryStorage } from '@akariworks/reserve-testing'
import { proposals } from '../recurrence/proposals.js'
import { moveStorage } from '../recurrence/recurrence-move.js'

test('proposal occupancy matches the former memory store at exact buffer and expiry boundaries', async () => {
  const store = memoryStorage({ resources: [], services: [] })
  const overlay = proposals()
  for (const [id, expiresAt] of [['a', 100], ['b', null]]) {
    const claim = { id, status: 'pending', expiresAt, lines: [
      { resource: 'room', blockedStart: 10, blockedEnd: 30, units: 2 },
      { resource: id, blockedStart: 15, blockedEnd: 25, units: 1 },
    ] }
    overlay.add(claim)
    await store.transaction(tx => tx.save(claim))
  }
  for (const ids of [['a'], ['b'], ['room'], ['room', 'a', 'b'], ['other']]) {
    for (const now of [99, 100, 101]) {
      for (const [from, to] of [[0, 10], [0, 11], [12, 15], [25, 30], [30, 40], [0, 40]]) {
        const sort = rows => rows.sort((a, b) => a.resource.localeCompare(b.resource))
        assert.deepEqual(sort(await overlay.busy(ids, from, to, now)), sort(await store.busy(ids, from, to, now)))
      }
    }
  }
})

test('a failed preview command never contributes allocations or enters a storage write', async () => {
  const store = { transaction: () => assert.fail('preview opened a writer') }
  const journal = { store, busy: async () => [] }
  const preview = moveStorage(journal, [{ id: 'a' }, { id: 'b' }], true)
  const claim = { id: 'a', expiresAt: null, lines: [
    { resource: 'room', blockedStart: 10, blockedEnd: 30, units: 1 },
  ] }
  await assert.rejects(preview.transaction(async tx => {
    await tx.save(claim)
    throw Error('abort')
  }), /abort/)
  const read = () => preview.transaction(tx => tx.busy(['room'], 10, 30, 0, 'b'))
  assert.deepEqual(await read(), [])
  await preview.transaction(tx => tx.save(claim))
  assert.equal((await read()).length, 1)
})
