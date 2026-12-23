import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query } from './fixtures.ts'

// Same permutations for every strategy. No concurrency or timing measurements.
const people = Array.from({ length: 10 }, (_, i) => 'staff' + i)
const strategies = ['round-robin', 'least-loaded', 'best-fit']
function sequence(seed) {
  const starts = Array.from({ length: 60 }, (_, i) => i % 12)
  for (let i = starts.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const j = Math.floor((seed / 2 ** 32) * (i + 1))
    ;[starts[i], starts[j]] = [starts[j], starts[i]]
  }
  return starts
}

async function run(assignment, slotStepMinutes, requests) {
  const seed = catalog(people.length)
  seed.services[1].duration = 30
  const store = memoryStorage(seed)
  const reserve = createReserve({
    clock,
    storage: () => store,
    settings: { slotStepMinutes },
    definitions: [
      {
        id: 'visits',
        version: 1,
        steps: [{ key: 'doctor', serviceId: 'other', resources: { anyOf: people }, assignment }],
      },
    ],
  })
  const api = reserve.forRequest({ scope: 'demo', offering: 'visits', principal: 'tester' })
  const offers = await api.availability.findPlans({
    range: query.range,
    limit: 12,
    projection: 'starts',
  })
  assert.equal(offers.length, 12)
  const refused = []
  for (const [i, slot] of requests.entries()) {
    const { plan } = offers[slot]
    try {
      await api.bookings.create({ key: 'checkout' + i, autoAssign: 'doctor', plan })
    } catch (error) {
      assert.equal(error.code, 'slot_taken')
      refused.push(offers[slot])
    }
  }
  const { claims, events } = store.inspect()
  assert.equal(claims.size, requests.length - refused.length)
  assert.equal(events.length, claims.size)
  if (slotStepMinutes === 30) assert.equal(refused.length, 0)
  const counts = people.map((id) => {
    const busy = [...claims.values()]
      .flatMap((c) => c.lines)
      .filter((l) => l.resource === id)
      .sort((a, b) => a.blockedStart - b.blockedStart)
    for (let i = 1; i < busy.length; i++) assert(busy[i - 1].blockedEnd <= busy[i].blockedStart)
    for (const offer of refused)
      assert(
        busy.some(
          (l) =>
            l.blockedStart < Date.parse(offer.endTime) &&
            l.blockedEnd > Date.parse(offer.startTime),
        ),
      )
    return busy.length
  })
  assert.equal(
    counts.reduce((sum, n) => sum + n, 0),
    claims.size,
  )
  return [claims.size, refused.length, Math.max(...counts) - Math.min(...counts), ...counts]
}

console.log(
  ['step_minutes', 'seed', 'strategy', 'accepted', 'rejected', 'spread', ...people].join(','),
)
for (const step of [30, 15]) {
  for (let seed = 1; seed <= 20; seed++) {
    const requests = sequence(seed)
    for (const strategy of strategies)
      console.log([step, seed, strategy, ...(await run(strategy, step, requests))].join(','))
  }
}
