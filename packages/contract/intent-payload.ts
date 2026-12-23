import type { Payload } from 'payload'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { CatalogCapacityError, createPayloadStorage } from '@akariworks/reserve-payload'
import { catalog, clock, stage } from './fixtures.ts'

export async function testIntentStorage(payload: Payload, layout: 'indexed' | 'embedded') {
  const store = createPayloadStorage(payload, { scope: randomUUID(), layout })
  const seed = catalog()
  const pool = seed.resources[2]
  pool.quantity = 2
  seed.resources[0].role = 'provider'
  await store.syncCatalog(seed)
  const api = createReservationEngine({ storage: store, actor: 'owner', clock })
  const steps = ['staff0', 'staff1'].map(id => ({
    id, serviceId: 'visit', startTime: stage.startTime,
    resourceIds: [id],
  }))
  const held = await api.holds.create({ key: 'hold', plan: { steps } })
  const bought = await api.holds.convert({ id: held.id, revision: held.revision, key: 'buy' })
  const { id, revision } = await api.bookings.confirm({ id: held.id, revision: bought.revision, key: 'confirm' })
  const move = { id, revision, startTime: '2032-01-05T11:00Z' }
  const preview = await api.bookings.previewReschedule(move)
  assert.equal(preview.plan.steps.length, 2)
  const moved = await api.bookings.reschedule({ ...move, key: 'move' })
  const saved = await store.claim(id)
  assert(saved)
  assert.deepEqual(saved.plan, preview.plan)
  assert.equal(saved.lines.length, 4)
  const at = Date.parse(move.startTime)
  assert.equal((await store.busy(['pool'], at, at + 1, clock())).length, 2)
  const patch = { resources: [{ ...pool, quantity: 1 }], services: [] }
  const conflicts = [{ resource: 'pool', peak: 2, quantity: 1 }]
  await assert.rejects(store.syncCatalog(patch), error => {
    assert.ok(error instanceof CatalogCapacityError)
    assert.deepEqual(error.conflicts, conflicts)
    return true
  })
  assert.equal((await store.resources(['pool'])).get('pool')?.quantity, 2)
  const result = await store.syncCatalog(patch, { onCapacityConflict: 'preserve' })
  assert.deepEqual(result.conflicts, conflicts)
  await api.bookings.cancel({ id, revision: moved.revision, key: 'cancel' })
  assert.equal((await store.busy(['pool'], at, at + 1, clock())).length, 0)
}
