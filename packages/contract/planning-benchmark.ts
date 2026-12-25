import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { parallel, range, sharedPool } from './planning-fixture.ts'
import { catalog, clock, query, stage } from './fixtures.ts'

const store = memoryStorage(catalog(100))
const { availability } = createReserve({ storage: () => store, clock }).forRequest({
  scope: 'clinic',
  principal: 'customer',
})
const resources = (count: number) => ({ anyOf: Array.from({ length: count }, (_, n) => 'staff' + n) })
const search = (projection: 'first' | 'summary', notBefore?: string) =>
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
for (const shift of sparseSeed.resources[99].schedules[0].recurringSlots!) shift.startTime = '16:00'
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
const hhmm = (minute: number) => new Date(minute * 60000).toISOString().slice(11, 16)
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
function poolQuery(count: number) {
  const { seed, rows } = sharedPool(count)
  const store = memoryStorage(seed)
  store.busy = async () => rows
  const api = createReserve({ storage: () => store, clock }).forRequest({
    scope: 'clinic', principal: 'customer',
  })
  return () => api.availability.findPlans(parallel)
}

const cases = [
  ['first', () => search('first'), 1, stage.startTime],
  ['late-first', () => search('first', '2032-02-03T15:00:00.000Z'), 1, '2032-02-03T15:00:00.000Z'],
  ['summary', () => search('summary'), 30, stage.startTime],
  ['two-step', plan, 5, stage.startTime],
  ['sparse-branch', branch, 1, '2032-01-05T15:00:00.000Z'],
  ['fragmented', fragmented, 96, '2032-01-05T00:02:00.000Z'],
  ['empty-pool', poolQuery(0), 100, stage.startTime],
  ['busy-pool', poolQuery(2000), 100, stage.startTime],
] as const

for (const [name, run, count, first] of cases) {
  const times = []
  for (let i = 0; i < 13; i++) {
    const start = performance.now()
    const result = await run()
    if (i >= 2) times.push(performance.now() - start)
    assert.equal(result.length, count)
    assert.equal('startTime' in result[0] ? result[0].startTime : result[0].firstAvailableAt, first)
  }
  times.sort((a, b) => a - b)
  console.log(name, 'median ms', times[5].toFixed(2))
}

// Regression workload for generation before the first result. Report deterministic work too.
for (const timezone of ['UTC', 'Europe/Warsaw']) {
  let candidates = 0
  const dense = createReserve({
    storage: () => store, clock, settings: { slotStepMinutes: 1 },
    observe(event) {
      if (event.kind === 'operation' && event.query?.kind === 'planner') candidates = event.query.candidates
    },
  }).forRequest({ scope: 'clinic', principal: 'customer', timezone })
  const times = []
  for (let i = 0; i < 13; i++) {
    const start = performance.now()
    const [offer] = await dense.availability.findPlans({
      range: { from: query.range.from, to: '2032-01-07' }, limit: 1,
      steps: [{ id: 'visit', resources: resources(100), serviceId: 'visit' }],
    })
    if (i >= 2) times.push(performance.now() - start)
    assert.deepEqual(offer.plan.steps[0].resourceIds, ['staff0'])
    assert.ok(candidates > 0 && candidates <= 200)
  }
  console.log('dense-first', timezone, 'median ms', times.sort((a, b) => a - b)[5].toFixed(2), 'candidates', candidates)
}

const lateWork = { candidates: 0, evaluations: 0, units: 0 }
const late = createReserve({
  storage: () => store, clock, settings: { slotStepMinutes: 1 },
  observe(event) {
    if (event.kind === 'operation' && event.query?.kind === 'planner') {
      const { candidates, evaluations, units } = event.query
      Object.assign(lateWork, { candidates, evaluations, units })
    }
  },
}).forRequest({ scope: 'clinic', principal: 'customer', timezone: 'Europe/Warsaw' })
const [lateOffer] = await late.availability.findPlans({
  range: { from: query.range.from, to: '2032-01-08' }, limit: 1,
  steps: [
    { id: 'one', serviceId: 'other', resources: resources(1) },
    { id: 'two', serviceId: 'visit', resources: resources(100), minGapMinutes: 2820, maxGapMinutes: 2820 },
  ],
})
assert.equal(lateOffer.plan.steps[1].startTime, '2032-01-07T08:00:00.000Z')
assert.ok(lateWork.candidates > 0 && lateWork.candidates <= 102)
assert.equal(lateWork.evaluations, 1)
console.log('late-dependency', lateWork)

// A narrow server window should avoid joining all later slots to each root.
const pair = ['a', 'b'].map((id, i) => ({ id, serviceId: 'other', resources: { allOf: ['staff' + i] } }))
let combinations = 0
const constrained = createReserve({
  storage: () => store, clock, settings: { slotStepMinutes: 1 },
  definitions: [{
    id: 'pair', version: 1,
    steps: pair.map(({ id, ...step }) => ({ key: id, ...step, ...(id === 'b' ? { maxGapMinutes: 0 } : {}) })),
  }],
  observe(event) {
    if (event.kind === 'operation' && event.query?.kind === 'planner') combinations = event.query.combinations
  },
}).forRequest({ scope: 'clinic', principal: 'customer', timezone: 'UTC', offering: 'pair' })
const pairs = await constrained.availability.findPlans({ range: query.range, steps: pair, limit: 50 })
assert.equal(pairs.length, 50)
assert.equal(combinations, 100)
console.log('server-window', { combinations })

// A wide penultimate step reuses a long prefix. Earlier staff are unavailable
// at the same instant, and the final step must still pass full evaluation.
const deepSteps = Array.from({ length: 8 }, (_, i) => ({
  id: 's' + i, serviceId: 'other',
  resources: i === 6 ? resources(100) : { allOf: ['staff' + i] },
  ...(i ? { parallelWith: 's0' } : {}),
}))
const deepTimes = []
for (let run = 0; run < 13; run++) {
  const start = performance.now()
  const plans = await availability.findPlans({ range: query.range, steps: deepSteps, limit: 100 })
  if (run >= 2) deepTimes.push(performance.now() - start)
  assert.equal(plans.length, 100)
  assert.equal(plans[0].plan.steps[6].resourceIds[0], 'staff6')
  assert.equal(plans[1].plan.steps[6].resourceIds[0], 'staff8')
  assert.equal(plans[93].startTime, '2032-01-05T09:15:00.000Z')
}
console.log('deep-parallel median ms', deepTimes.sort((a, b) => a - b)[5].toFixed(2))

// A blocked prefix should never reach the heap or the plan expander.
for (const minutes of [330, 480]) {
  const seed = catalog(100)
  const store = memoryStorage(seed)
  const blockedStart = Date.parse(stage.startTime)
  const rows = seed.resources.slice(0, 100).map(({ id: resource }) => ({
    resource, units: 1, blockedStart, blockedEnd: blockedStart + minutes * 60_000,
  }))
  store.busy = async () => rows
  let candidates = 0
  const { availability } = createReserve({
    storage: () => store, clock, settings: { slotStepMinutes: 1 },
    observe(event) {
      if (event.kind === 'operation' && event.query?.kind === 'planner') candidates = event.query.candidates
    },
  }).forRequest({ scope: 'clinic', principal: 'customer', timezone: 'UTC' })
  const samples = []
  for (let run = 0; run < 13; run++) {
    const start = performance.now()
    const plans = await availability.findPlans({
      range: query.range, limit: 1, steps: [
        { id: 'a', serviceId: 'visit', resources: resources(100) },
        { id: 'b', serviceId: 'other', resources: resources(1), maxGapMinutes: 0 },
      ],
    })
    if (run >= 2) samples.push(performance.now() - start)
    assert.equal(plans.length, minutes === 480 ? 0 : 1)
    if (plans.length) assert.equal(Date.parse(plans[0].startTime), blockedStart + minutes * 60_000)
    assert.equal(candidates, minutes === 480 ? 0 : 101)
  }
  console.log('blocked-prefix', { minutes, candidates, medianMs: samples.sort((a, b) => a - b)[5] })
}

// The second step opens at 14:30. Every root before 13:30 is unreachable.
const delayed = memoryStorage(catalog(21))
const opening = Date.parse(stage.startTime)
delayed.busy = async () => [{
  resource: 'staff20', units: 1, blockedStart: opening, blockedEnd: opening + 330 * 60_000,
}]
let generated = 0
const delayedApi = createReserve({
  storage: () => delayed, clock, settings: { slotStepMinutes: 1 },
  observe(event) {
    if (event.kind === 'operation' && event.query?.kind === 'planner') generated = event.query.candidates
  },
}).forRequest({ scope: 'clinic', principal: 'customer', timezone: 'UTC' })
const delayedTimes = []
for (let run = 0; run < 13; run++) {
  const start = performance.now()
  const [offer] = await delayedApi.availability.findPlans({
    range: query.range, limit: 1, steps: [
      { id: 'a', serviceId: 'visit', resources: resources(20) },
      { id: 'b', serviceId: 'other', resources: { allOf: ['staff20'] }, maxGapMinutes: 0 },
    ],
  })
  if (run >= 2) delayedTimes.push(performance.now() - start)
  assert.equal(offer.startTime, '2032-01-05T13:30:00.000Z')
  assert.deepEqual(offer.plan.steps[0].resourceIds, ['staff0'])
  assert.ok(generated <= 41)
}
console.log('delayed-second', { generated, medianMs: delayedTimes.sort((a, b) => a - b)[5] })

// Alternating blocks force a recheck of the same lightly loaded shared pool.
for (const minutes of [120, 240, 480]) {
  const seed = catalog(102)
  seed.resources.at(-1)!.quantity = 2
  Object.assign(seed.services[0], { duration: 1, requiredResources: ['pool', 'staff0', 'staff1'] })
  const store = memoryStorage(seed)
  const rows = Array.from({ length: minutes }, (_, i) => opening + i * 60_000).flatMap((blockedStart, i) => [
    { resource: 'pool', units: 1, blockedStart, blockedEnd: blockedStart + 30_000 },
    { resource: 'staff' + (i % 2), units: 1, blockedStart, blockedEnd: blockedStart + 60_000 },
  ])
  store.busy = async () => rows
  let scans = 0
  const { availability } = createReserve({
    storage: () => store, clock, settings: { slotStepMinutes: 1 },
    observe(event) {
      if (event.kind === 'operation' && event.query) scans = event.query.intervalScans ?? 0
    },
  }).forRequest({ scope: 'clinic', principal: 'customer', timezone: 'UTC' })
  const anyOf = Array.from({ length: 100 }, (_, i) => 'staff' + (i + 2))
  const samples = []
  for (let run = 0; run < 9; run++) {
    const start = performance.now()
    const plans = await availability.findPlans({
      range: query.range, limit: 1,
      steps: [{ id: 'one', serviceId: 'visit', resources: { anyOf } }],
    })
    if (run >= 2) samples.push(performance.now() - start)
    assert.equal(plans.length, minutes === 480 ? 0 : 1)
    if (plans.length) assert.equal(Date.parse(plans[0].startTime), opening + minutes * 60_000)
    assert.ok(scans > 0 && scans <= 6 * minutes * anyOf.length)
  }
  console.log('alternating-blocks', { minutes, scans, medianMs: samples.sort((a, b) => a - b)[3] })
}

// Keep the search live for 28 days without retaining plans in the observer.
{
  const store = memoryStorage(catalog(2))
  let maxIndexRows = 0
  let evaluations = 0
  const { availability } = createReserve({
    storage: () => store, clock, settings: { slotStepMinutes: 1 },
    policies: { booking: [{ code: 'veto', allows: () => false }] },
    observe(event) {
      if (event.kind === 'operation' && event.query?.kind === 'planner') {
        maxIndexRows = event.query.maxIndexRows ?? 0
        evaluations = event.query.evaluations
      }
    },
  }).forRequest({ scope: 'clinic', principal: 'customer', timezone: 'UTC' })
  const plans = await availability.findPlans({
    range: { from: query.range.from, to: '2032-02-02' },
    steps: [
      { id: 'a', serviceId: 'other', resources: { allOf: ['staff0'] } },
      { id: 'b', serviceId: 'other', resources: { allOf: ['staff1'] }, parallelWith: 'a' },
    ],
  })
  assert.equal(plans.length, 0)
  assert.equal(evaluations, 28 * 421)
  assert.ok(maxIndexRows > 0 && maxIndexRows <= 256)
  console.log('moving-window', { evaluations, maxIndexRows })
}
