import assert from 'node:assert/strict'
import test from 'node:test'
import { ReservationError } from '@akariworks/reserve'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog } from './fixtures.ts'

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
test('Same inputs | search, findPlans, check, evaluate and booking | Europe/Warsaw', async () => {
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
        policies: {
          booking: [{ code: 'veto', allows: ({ allocations }) =>
            !allocations.some(l => l.resource === 'staff0' && l.startTime === iso(30)) }],
        },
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
        for (const { id, resources } of alternatives) {
          const plans = await availability.findPlans({
            range: query.range, limit: 100,
            steps: [{ ...common, id: 'visit', resources: { allOf: resources } }],
          })
          assert.deepEqual(plans, expected.filter(row => row.alternativeId === id)
            .map(({ plan, startTime, endTime }) => ({ plan, startTime, endTime })))
        }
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

test('split shifts intersect in order across staff and a mandatory pool', async () => {
  const seed = catalog()
  seed.services[0].duration = 15
  const from = '2032-01-05'
  const range = { from, to: '2032-01-06' }
  const shifts = [
    [['11:00', '12:00'], ['09:00', '10:00'], ['09:45', '10:15']],
    [['08:00', '09:00'], ['09:30', '09:45'], ['10:00', '11:30']],
    [['09:00', '10:15'], ['10:30', '11:15'], ['11:30', '12:00']],
  ]
  for (const [i, resource] of seed.resources.entries()) {
    resource.schedules = [{ scheduleType: 'manual', manualSlots: shifts[i].map(([startTime, endTime]) =>
      ({ date: from, startTime, endTime })) }]
  }
  const storage = memoryStorage(seed)
  const { availability, bookings } = createReservationEngine({
    storage, actor: 'owner', clock: () => Date.parse('2032-01-01T00:00Z'),
  })
  const step = { serviceId: 'visit', resources: { allOf: ['staff0', 'staff1'] } }
  const slots = await availability.search({ range, ...step })
  const plans = await availability.findPlans({ range, steps: [{ ...step, id: 'visit' }] })
  assert.deepEqual(slots.map(s => s.startTime), ['09:30', '10:00', '11:00'].map(t => from + 'T' + t + ':00.000Z'))
  assert.deepEqual(plans.map(p => p.plan), slots.map(s => s.plan))
  for (const { plan, startTime } of plans) await bookings.create({ plan, key: startTime })
  assert.deepEqual(await availability.search({ range, ...step }), [])
})
