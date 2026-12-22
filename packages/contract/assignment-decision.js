import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock } from './fixtures.js'

// Isolate the part of a locked checkout between the occupancy read and save.
// Each sample uses the same synthetic load and a fresh in-memory store.
const people = Array.from({ length: 100 }, (_, i) => 'staff' + i)
const day = Date.parse('2032-01-05T09:00Z')
const halfHour = 30 * 60_000
const busy = people.flatMap(resource => Array.from({ length: 12 }, (_, i) => ({
  resource, units: 1, blockedStart: day + i * halfHour, blockedEnd: day + (i + 1) * halfHour,
})))
const input = {
  key: 'create', autoAssign: 'doctor',
  plan: {
    definition: { id: 'consultation', version: 1 },
    steps: [{
      id: 'visit', serviceId: 'other', resourceIds: [people[0]], startTime: '2032-01-05T15:00Z',
    }],
  },
}
const seed = catalog(people.length)
seed.services[1].duration = 30

async function measure(assignment, attempts) {
  let start, elapsed, tried
  const reserve = createReserve({
    clock,
    definitions: [{
      ...input.plan.definition,
      steps: [{ key: 'doctor', serviceId: 'other', resources: { anyOf: people }, assignment }],
    }],
    policies: {
      booking: [{
        code: 'qualified',
        allows({ steps }) {
          tried++
          return steps[0].resourceIds[0] === people[attempts - 1]
        },
      }],
    },
    storage() {
      const store = memoryStorage(seed)
      return {
        ...store,
        transaction: run => store.transaction(tx => run({
          ...tx,
          async busy(ids, from, to) {
            assert.equal(ids.length, people.length)
            assert(from <= day && to >= day + 12 * halfHour)
            start = performance.now()
            return busy
          },
          save(claim) {
            elapsed = performance.now() - start
            assert.equal(claim.lines[0].resource, people[attempts - 1])
            return tx.save(claim)
          },
        })),
      }
    },
  })
  const times = []
  for (let i = 0; i < 120; i++) {
    tried = 0
    elapsed = undefined
    const api = reserve.forRequest({ scope: 'test', principal: 'customer', offering: 'consultation' })
    await api.bookings.create(input)
    assert.equal(tried, attempts)
    assert(Number.isFinite(elapsed))
    if (i >= 20) times.push(elapsed)
  }
  times.sort((a, b) => a - b)
  console.log([assignment, attempts, busy.length, times.length,
    times[49].toFixed(3), times[94].toFixed(3)].join(','))
}

console.log('strategy,attempts,rows,n,p50_ms,p95_ms')
for (const attempts of [1, 100]) {
  for (const strategy of ['round-robin', 'least-loaded', 'best-fit']) await measure(strategy, attempts)
}
