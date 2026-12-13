import assert from 'node:assert/strict'
import test from 'node:test'
import { createReservationEngine, ReservationError } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog } from './fixtures.js'

const dates = [
  ['2032-01-05', '2032-01-06', '2032-01-04T23:00Z', 5],
  ['2027-03-28', '2027-03-29', '2027-03-27T23:00Z', 4],
  ['2027-10-31', '2027-11-01', '2027-10-30T22:00Z', 6],
]
const alternatives = [
  { id: 'a', resources: ['staff0'] },
  { id: 'b', resources: ['staff1'] },
  { id: 'both', resources: ['staff0', 'staff1'] },
]
test('Same inputs | search vs check vs booking | Europe/Warsaw', async () => {
  let decisions = 0, accepted = 0, summaries = 0
  for (const [from, to, midnight, hours] of dates) {
    const ms = min => Date.parse(midnight) + min * 60000
    const iso = min => new Date(ms(min)).toISOString()
    for (const durationType of ['fixed', 'flexible', 'full-day']) {
      const fixed = durationType === 'fixed'
      const seed = catalog()
      Object.assign(seed.services[0], {
        durationType, duration: 30, bufferTimeBefore: 10, bufferTimeAfter: 5,
        ...(fixed ? { durationOverride: { min: 30, max: 60 } } : {}),
      })
      for (const r of seed.resources) {
        r.schedules = [{ scheduleType: 'manual', manualSlots: [
          { date: from, startTime: r.id === 'staff1' ? '00:10' : '00:00', endTime: '05:00' },
        ] }]
      }
      Object.assign(seed.resources[2], { capacityMode: 'per-guest', quantity: 2 })
      const session = () => createReservationEngine({
        clock: () => Date.parse('2026-01-01T00:00Z'), timezone: 'Europe/Warsaw',
        actor: 'owner', allowDurationOverride: true, storage: memoryStorage(seed),
        providers: [{ code: 'staff', version: 'v1', asOf: Date.parse('2026-01-01T00:00Z'), maxAgeMs: 1000,
          intervals: [{ resource: 'staff1', blockedStart: ms(75), blockedEnd: ms(106) }] }],
        policies: [{ code: 'veto', allows: ({ allocations }) =>
          !allocations.some(l => l.resource === 'staff0' && l.startTime === iso(30)) }],
      })
      const { availability } = session()
      for (const guestCount of [2, 3]) {
        const party = { guestCount, ...(fixed ? { durationMinutes: 45 } : {}) }
        const common = { serviceId: 'visit', ...party }
        const query = { ...common, range: { from, to }, alternatives }
        const offers = await availability.search(query)
        const expected = []
        for (let minute = 0; minute < hours * 60; minute += 5) {
          const time = { startTime: iso(minute), ...(durationType === 'flexible' ? { endTime: iso(minute + 30) } : {}) }
          for (const { id, resources } of alternatives) {
            const check = await availability.check({ ...common, resourceIds: resources, ...time })
            const plan = { steps: [{ id: 'visit', serviceId: 'visit', resourceIds: resources, ...time, ...party }] }
            const result = await availability.evaluate({ plan })
            assert.deepEqual(result, check.available ? { available: true } : check)
            let rejection
            try {
              await session().bookings.create({ key: 'one', plan })
            } catch (error) {
              if (!(error instanceof ReservationError)) throw error
              rejection = error.code
            }
            assert.equal(rejection, check.available ? undefined : check.reason)
            if (check.available) expected.push({
              date: from, startTime: time.startTime, endTime: check.endTime, resources, alternativeId: id,
              plan: durationType === 'full-day' ? plan : { steps: [{ ...plan.steps[0], endTime: check.endTime }] },
            })
            decisions++
          }
        }
        assert.deepEqual(offers, expected)
        accepted += expected.length
        const starts = new Set(expected.map(row => row.startTime))
        assert.deepEqual(await availability.search({ ...query, projection: 'summary' }), [
          { date: from, slotCount: starts.size, firstAvailableAt: expected[0]?.startTime ?? null },
        ])
        summaries++
      }
    }
  }
  assert.deepEqual({ decisions, accepted, summaries }, { decisions: 3240, accepted: 252, summaries: 18 })
})
