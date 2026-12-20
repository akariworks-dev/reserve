import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage } from './fixtures.js'

const store = memoryStorage(catalog(100))
const { availability } = createReserve({ storage: () => store, clock }).forRequest({
  scope: 'clinic',
  principal: 'customer',
})
const resources = (count) => ({ anyOf: Array.from({ length: count }, (_, n) => 'staff' + n) })
const range = { from: query.range.from, to: '2032-02-04' }
const search = (projection, notBefore) =>
  availability.search({
    ...query,
    resources: resources(100),
    range,
    projection,
    notBefore,
  })
const plan = () =>
  availability.findPlans({
    range,
    limit: 5,
    steps: [
      { id: 'one', serviceId: 'visit', resources: resources(20) },
      { id: 'two', serviceId: 'other', resources: resources(20), maxGapMinutes: 30 },
    ],
  })
// The final step depends on the first, independently of the parallel team.
const sparseSeed = catalog(100)
for (const shift of sparseSeed.resources[99].schedules[0].recurringSlots) shift.startTime = '16:00'
const sparseStore = memoryStorage(sparseSeed)
const sparse = createReserve({ storage: () => sparseStore, clock }).forRequest({
  scope: 'clinic',
  principal: 'customer',
})
const branch = () =>
  sparse.availability.findPlans({
    range: query.range,
    limit: 1,
    steps: [
      { id: 'one', serviceId: 'visit', resources: resources(20) },
      { id: 'parallel', serviceId: 'other', resources: resources(20), parallelWith: 'one' },
      {
        id: 'late',
        serviceId: 'other',
        resources: { allOf: ['staff99'] },
        after: 'one',
        maxGapMinutes: 0,
      },
    ],
  })
// Each team member and the mandatory pool has 96 disjoint shifts.
// Their staggered starts leave one five-minute appointment per intersection.
const split = catalog()
split.services[0].duration = 5
const hhmm = minute => new Date(minute * 60000).toISOString().slice(11, 16)
for (const [offset, resource] of split.resources.entries()) {
  resource.schedules = [{ scheduleType: 'manual', manualSlots: Array.from({ length: 96 }, (_, i) => ({
    date: query.range.from, startTime: hhmm(i * 15 + offset), endTime: hhmm(i * 15 + 7 + offset),
  })) }]
}
const splitStore = memoryStorage(split)
const team = createReserve({ storage: () => splitStore, clock }).forRequest({
  scope: 'clinic', principal: 'customer',
})
const fragmented = () => team.availability.search({ ...query, resources: { allOf: ['staff0', 'staff1'] } })
// Both steps use the same pool. Keep storage work constant across attempts.
function sharedPool(count) {
  const seed = catalog()
  seed.resources[2].quantity = 3
  const store = memoryStorage(seed)
  const rows = Array.from({ length: count }, (_, i) => {
    const blockedStart = Date.parse(range.from) + i * 15 * 60000
    return { resource: 'pool', blockedStart, blockedEnd: blockedStart + 10 * 60000, units: 1 }
  })
  store.busy = async () => rows
  const api = createReserve({ storage: () => store, clock }).forRequest({
    scope: 'clinic', principal: 'customer',
  })
  return () => api.availability.findPlans({
    range, limit: 100,
    steps: [
      { id: 'one', serviceId: 'visit', resources: { allOf: ['staff0'] } },
      { id: 'two', serviceId: 'visit', resources: { allOf: ['staff1'] }, parallelWith: 'one' },
    ],
  })
}

for (const [name, run, count, first] of [
  ['first', () => search('first'), 1, stage.startTime],
  ['late-first', () => search('first', '2032-02-03T15:00:00.000Z'), 1, '2032-02-03T15:00:00.000Z'],
  ['summary', () => search('summary'), 30, stage.startTime],
  ['two-step', plan, 5, stage.startTime],
  ['sparse-branch', branch, 1, '2032-01-05T15:00:00.000Z'],
  ['fragmented', fragmented, 96, '2032-01-05T00:02:00.000Z'],
  ['empty-pool', sharedPool(0), 100, stage.startTime],
  ['busy-pool', sharedPool(2000), 100, stage.startTime],
]) {
  const times = []
  for (let i = 0; i < 13; i++) {
    const start = performance.now()
    const result = await run()
    if (i >= 2) times.push(performance.now() - start)
    assert.equal(result.length, count)
    assert.equal(result[0].startTime ?? result[0].firstAvailableAt, first)
  }
  times.sort((a, b) => a - b)
  console.log(name, 'median ms', times[5].toFixed(2))
}
