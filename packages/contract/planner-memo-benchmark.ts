import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query } from './fixtures.ts'

// The second step is parallel to the first, so each root instant gives
// exactly one [first, last] window regardless of the assigned employee.
async function measure(size: number, mode: 'empty' | 'veto' | 'last') {
  const seed = catalog(size + 1)
  if (mode === 'empty') {
    for (const shift of seed.resources[size].schedules[0].recurringSlots!) shift.startTime = '09:05'
  }
  const store = memoryStorage(seed)
  const staff = Array.from({ length: size }, (_, i) => 'staff' + i)
  const input = {
    range: query.range, limit: 100,
    steps: [
      { id: 'a', serviceId: 'other', resources: { anyOf: staff } },
      { id: 'b', serviceId: 'other', resources: { allOf: ['staff' + size] }, parallelWith: 'a' },
    ],
  }
  let combinations = 0, evaluations = 0
  const plans = new Set<string>()
  const windows = new Set<number>()
  let trace = true
  const { availability } = createReserve({
    storage: () => store, clock, settings: { slotStepMinutes: 15 },
    policies: { booking: [{
      code: 'team',
      allows({ steps }) {
        if (trace) {
          windows.add(steps[0].startMs)
          plans.add(JSON.stringify(steps.map(step => [step.startMs, step.endMs, step.resourceIds])))
        }
        return mode === 'last' && steps[0].resourceIds[0] === staff.at(-1)
      },
    }] },
    observe(event) {
      if (event.kind === 'operation' && event.query?.kind === 'planner') {
        combinations = event.query.combinations
        evaluations = event.query.evaluations
      }
    },
  }).forRequest({ scope: 'clinic', principal: 'customer', timezone: 'UTC' })

  const offers = await availability.findPlans(input)
  trace = false
  const starts = 29 // 09:00 through 16:00 inclusive
  const probes = combinations - evaluations
  assert.equal(probes, mode === 'empty' ? starts : starts * size)
  assert.equal(evaluations, mode === 'empty' ? 0 : starts * size)
  assert.equal(windows.size, mode === 'empty' ? 0 : starts)
  assert.equal(plans.size, evaluations)
  assert.equal(offers.length, mode === 'last' ? starts : 0)
  for (const offer of offers) assert.deepEqual(offer.plan.steps[0].resourceIds, [staff.at(-1)])
  const samples = []
  for (let i = 0; i < 13; i++) {
    const start = performance.now()
    const result = await availability.findPlans(input)
    const elapsed = performance.now() - start
    assert.deepEqual(result, offers)
    if (i >= 2) samples.push(elapsed)
  }
  console.log(JSON.stringify({ mode, size, probes, distinctWindows: starts,
    skippedEmptyWindows: mode === 'empty' ? starts * size - probes : 0,
    evaluations, duplicatePlans: evaluations - plans.size, offers: offers.length,
    medianMs: +samples.sort((a, b) => a - b)[5].toFixed(3) }))
}

await measure(1, 'empty')
await measure(80, 'empty')
await measure(80, 'veto')
await measure(80, 'last')
