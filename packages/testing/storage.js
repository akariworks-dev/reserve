import assert from 'node:assert/strict'
import { createAdmin } from '@reserve/engine/admin'
import { createReservationEngine } from '@reserve/engine'

// Use a fresh, empty scope. The caller supplies the adapter and owns teardown.
export async function verifyStorage(storage) {
  const admin = createAdmin(storage)
  await admin.catalog.apply({
    services: [{ id: 'consultation', durationType: 'fixed', duration: 30, requiredResources: ['room'] }],
    resources: ['a', 'b', 'room'].map(id => ({
      id, quantity: 1, capacityMode: 'per-reservation',
      schedules: [{ scheduleType: 'manual', manualSlots: [
        { date: '2032-01-05', startTime: '09:00', endTime: '17:00' },
      ] }],
    })),
  })
  const clock = () => Date.parse('2032-01-04T00:00Z')
  const options = { clock, actor: 'owner', storage }
  const api = createReservationEngine(options)
  const book = resource => ({
    key: resource, plan: { steps: [{
      id: 'visit', startTime: '2032-01-05T09:00Z', serviceId: 'consultation', resourceIds: [resource],
    }] },
  })
  const fault = createReservationEngine({
    ...options,
    storage: {
      ...storage,
      transaction: run => storage.transaction(tx => run({
        ...tx, enqueue: async event => { await tx.enqueue(event); throw Error('abort checkout') },
      })),
    },
  })
  await assert.rejects(fault.bookings.create(book('a')), /abort checkout/)
  assert.equal(await storage.transaction(tx => tx.command('owner', 'a')), undefined)
  const results = await Promise.allSettled(['a', 'b'].map(id => api.bookings.create(book(id))))
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'slot_taken')
  const index = results.findIndex(r => r.status === 'fulfilled')
  const receipt = results[index].value
  assert.deepEqual(await api.bookings.create(book(index ? 'b' : 'a')), receipt)
  const change = { id: receipt.id, revision: receipt.revision, key: 'cancel' }
  await api.bookings.cancel(change)
  await assert.rejects(api.bookings.cancel({ ...change, key: 'stale' }), { code: 'stale_revision' })
  assert.equal((await api.availability.evaluate({ plan: book('a').plan })).available, true)
}
