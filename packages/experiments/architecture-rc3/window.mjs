import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
import { catalog } from '../../contract/fixtures.ts'
import assert from 'node:assert/strict'
// Evaluate a necessary lower bound using the public API, with frozen clocks.
// The original booking policy still runs on all surviving candidates.
const dates = [
  ['Europe/Warsaw', '2027-03-28', '2027-03-29', '2027-03-28T01:00Z'],
  ['Europe/Warsaw', '2027-10-31', '2027-11-01', '2027-10-31T01:00Z'],
  ['UTC', '2032-01-05', '2032-01-06', '2032-01-05T03:00Z'],
]
let checks = 0
for (const [timezone, from, to, bound] of dates) {
  const range = { from, to }
  for (const durationType of ['fixed', 'flexible', 'full-day']) {
    const seed = catalog(2)
    for (const r of seed.resources.slice(0, 2))
      for (const shift of r.schedules[0].recurringSlots)
        Object.assign(shift, { startTime: '00:00', endTime: '06:00' })
    Object.assign(seed.services[1], {
      durationType,
      duration: 30,
      bufferTimeBefore: 5,
      bufferTimeAfter: 5,
    })
    const storage = memoryStorage(seed)
    const resources = { anyOf: ['staff0', 'staff1'] }
    const serviceId = 'other'
    for (const delta of [-1, 0, 1]) {
      const lower = Date.parse(bound) + delta
      const now = lower - 60 * 60000
      const api = createReserve({
        clock: () => now,
        storage: () => storage,
        policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 60 })] },
      }).forRequest({ principal: 'owner', scope: 'demo', timezone })
      for (const request of [undefined, lower + 30 * 60000]) {
        const baseline = request === undefined ? undefined : new Date(request).toISOString()
        const clipped = new Date(Math.max(request ?? -Infinity, lower)).toISOString()
        const compare = async (find) => {
          const a = await find(baseline)
          const b = await find(clipped)
          assert.deepEqual(b, a)
          checks++
        }
        for (const projection of ['slots', 'first', 'summary', 'days', 'resources'])
          await compare((notBefore) =>
            api.availability.search({ range, serviceId, resources, projection, notBefore }),
          )
        for (const projection of ['plans', 'starts'])
          await compare((notBefore) =>
            api.availability.findPlans({
              range,
              steps: [{ id: 'one', serviceId, resources }],
              projection,
              limit: 10,
              notBefore,
            }),
          )
      }
    }
  }
}
assert.equal(checks, 378)
console.log(JSON.stringify({ checks, discrepancies: 0 }))
