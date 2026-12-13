import { createReservationEngine, importClaims } from '@reserve/engine'
import { memoryStorage } from '@reserve/testing'
const storage = memoryStorage({ resources: [], services: [] })
const engine = createReservationEngine({ actor: 'user', storage })
const slots = await engine.availability.search({
  serviceId: 'a', range: { from: '2032-01-01', to: '2032-01-02' },
  resources: { anyOf: ['b'] }, projection: 'slots',
})
slots[0]?.startTime.toUpperCase()

import { reservationPlugin, reservationCollections, createPayloadStorage } from '@reserve/payload'
import { createReserveClient } from '@reserve/sdk'
reservationPlugin({
  collectionPrefix: 'calendar-v2', slotStepMinutes: 15, pendingUntil: 'start', rescheduleStatus: 'pending',
  authorize: () => ({ scope: 'org', actor: 'customer', transitionPolicies: [
    ({ claim, action, nowMs }) => action !== 'reschedule' || claim.lines.every(l => Date.parse(l.startTime) > nowMs),
  ] }),
})
reservationCollections({ collectionPrefix: 'calendar-v2' })
async function migrate(store: ReturnType<typeof createPayloadStorage>) {
  await store.syncCatalog({ services: [], resources: [] })
  return importClaims(store, { claims: [], pendingUntil: 'start', dryRun: true })
}
void migrate
const [day] = await createReserveClient().availability.search({
  serviceId: 'a', range: { from: '2032-01-01', to: '2032-01-02' },
  alternatives: [{ id: 'group', resources: ['b', 'c'] }], projection: 'summary',
})
day.slotCount.toFixed()
const check = await engine.availability.check({
  serviceId: 'a', startTime: '2032-01-01T10:00Z', resourceIds: ['b'], durationMinutes: 45,
})
if (check.available) check.endTime.toUpperCase()
createReserveClient().bookings.cancel({ id: 'b', key: 'cancel', revision: 1 })

import { effectiveStatus, bookingWindow, type BookingStep } from '@reserve/engine'
const steps: BookingStep[] = [{
  id: 'one', service: 'a', startTime: '2032-01-05T09:00Z',
  resources: [{ id: 'b', role: 'provider' }, { id: 'room' }],
}]
const typed = createReservationEngine({
  actor: 'owner', storage, rescheduleNoticeMinutes: 60,
  policies: [bookingWindow({ minimumNoticeMinutes: 10 }), {
    code: 'units', allows: ({ allocations }) => allocations.every(line =>
      line.units > 0 && line.blockedStart < line.blockedEnd),
  }],
  transitionPolicies: [({ proposed }) => proposed.lines.length > 0],
})
const held = await typed.holds.create({ steps, key: 'hold' })
effectiveStatus(held, Date.now())
const sdk = createReserveClient()
const visit = await sdk.holds.convert({ id: held.id, revision: held.revision, key: 'buy' })
const move = { id: visit.id, revision: visit.revision, startTime: '2032-01-05T10:00Z' }
const preview = await sdk.bookings.previewReschedule(move)
preview.lines[0]?.stepId?.toUpperCase()
await sdk.bookings.reschedule({ ...move, key: 'move' })
// @ts-expect-error a move specifies one form
await typed.bookings.reschedule({ ...move, steps, key: 'mixed' })
// @ts-expect-error never send steps and stages together
await typed.bookings.create({ key: 'mixed', steps, stages: [] })
