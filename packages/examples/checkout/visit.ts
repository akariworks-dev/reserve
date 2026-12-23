import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Catalog } from '@akariworks/reserve/storage'
import type { Host } from '@akariworks/reserve'

const target = new URL(process.env.RESERVE_TEST_PG ?? '')
assert.equal(target.protocol, 'postgres:')
assert.equal(target.hostname, '127.0.0.1')
assert.equal(target.pathname, '/reserve_contract')
assert.equal(target.search, '')
export const connectionString = target.href
export const context = { scope: randomUUID(), principal: 'visitor', timezone: 'UTC' }
export const catalog: Catalog = {
  services: [{ id: 'visit', durationType: 'fixed', duration: 30, requiredResources: [] }],
  resources: [{ id: 'room', quantity: 1, capacityMode: 'per-reservation',
    schedules: [{ scheduleType: 'manual', manualSlots: [
      { date: '2032-01-05', startTime: '09:00', endTime: '10:00' },
    ] }] }],
}

export async function visit(api: ReturnType<Host['forRequest']>) {
  const [offer] = await api.availability.search({
    serviceId: 'visit', resources: { anyOf: ['room'] }, projection: 'first',
    range: { from: '2032-01-05', to: '2032-01-06' },
  })
  assert.ok(offer)
  const hold = await api.holds.create({ plan: offer.plan, key: 'hold' })
  const input = { id: hold.id, revision: hold.revision, key: 'convert' }
  const receipt = await api.holds.convert(input)
  assert.equal(receipt.status, 'pending')
  assert.deepEqual(await api.holds.convert(input), receipt)
  const current = await api.bookings.get({ id: receipt.id })
  assert.equal(current.revision, receipt.revision)
  return receipt
}
