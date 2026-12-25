import assert from 'node:assert/strict'
import test from 'node:test'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query } from './fixtures.ts'

test('lazy planning agrees with exhaustive exact checks across timezones and dependencies', async () => {
  const { range } = query
  const dependencies = ['a', 'b'].flatMap(after =>
    [0, 60].flatMap(gap => [true, false].map(parallel => ({ after, gap, parallel }))))
  const capacity = [true, false].flatMap(shared => [0, 10].map(buffer => ({ shared, buffer })))
  for (const timezone of ['UTC', 'Europe/Warsaw', 'America/New_York']) {
    for (const dependency of dependencies) {
      for (const load of capacity) await compare({ timezone, ...dependency, ...load })
    }
  }

  async function compare(scenario: {
    timezone: string; parallel: boolean; shared: boolean; after: string; gap: number; buffer: number
  }) {
    const { timezone, parallel, shared, after, gap, buffer } = scenario
    const seed = catalog(3)
    for (const staff of seed.resources.slice(0, 3)) {
      staff.schedules = [{ scheduleType: 'manual', manualSlots: [
        { date: range.from, startTime: '09:00', endTime: '12:00' },
      ] }]
    }
    seed.services[0].bufferTimeAfter = buffer
    const store = memoryStorage(seed)
    const { availability } = createReserve({
      storage: () => store, clock, settings: { slotStepMinutes: 60 },
    }).forRequest({ scope: 'clinic', principal: 'customer', timezone })
    const steps = [
      { id: 'a', serviceId: 'visit', resources: { anyOf: ['staff1', 'staff0'] } },
      { id: 'b', serviceId: shared ? 'visit' : 'other', resources: { anyOf: ['staff2', 'staff0'] },
        ...(parallel ? { parallelWith: 'a' } : { maxGapMinutes: gap }) },
      { id: 'c', serviceId: 'other', resources: { anyOf: ['staff0', 'staff2'] }, after, maxGapMinutes: gap },
    ]
    const [first, second, third] = await Promise.all(steps.map(async ({ id, serviceId, resources }) => {
      const offers = await availability.search({ range, serviceId, resources })
      return offers.map(offer => ({ ...offer.plan.steps[0], id }))
    }))
    type Step = typeof first[number]
    function follows(parent: Step, child: Step) {
      const elapsed = Date.parse(child.startTime) - Date.parse(parent.endTime!)
      return elapsed >= 0 && elapsed <= gap * 60_000
    }
    const expected: { steps: Step[] }[] = []
    for (const a of first) for (const b of second) {
      if (parallel ? a.startTime !== b.startTime : !follows(a, b)) continue
      for (const c of third) {
        if (!follows(after === 'a' ? a : b, c)) continue
        const plan = { steps: [a, b, c] }
        if ((await availability.evaluate({ plan })).available) expected.push(plan)
      }
    }
    const input = { range, steps, limit: 100 }
    const all = await availability.findPlans(input)
    const starts = await availability.findPlans({ ...input, projection: 'starts' })
    const unique = expected.filter((plan, i) => !i ||
      plan.steps[0].startTime !== expected[i - 1].steps[0].startTime)
    assert.deepEqual(all.map(o => o.plan), expected.slice(0, 100), JSON.stringify(scenario))
    assert.deepEqual(starts.map(o => o.plan), unique.slice(0, 100), JSON.stringify(scenario))
  }
})
