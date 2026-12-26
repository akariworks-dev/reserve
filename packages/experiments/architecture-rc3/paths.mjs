import { createReserve } from '@akariworks/reserve'
import { seriesOperations } from '@akariworks/reserve-contracts/series'
import { executeSeries } from '@akariworks/reserve-recurrence/adapter'
import { previewAvailability } from '@akariworks/reserve-recurrence/preview'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'
import assert from 'node:assert/strict'
import { waitlistJournal } from '../../payload/waitlist-journal.js'
const emit = (data) => console.log(JSON.stringify(data))
const storage = memoryStorage(catalog())
const ctx = { actor: 'owner', clock, storage }
const plan = visits([stage])
const rule = {
  first: '2032-01-05',
  time: '09:00',
  timeZone: 'UTC',
  frequency: 'daily',
  count: 3,
  exlude: ['2032-01-06'],
}
const result = await previewAvailability(ctx, { plan, rule })
assert.equal(result.occurrences.length, 3)
const route = seriesOperations.find((r) => r.name === 'preview')
assert.throws(() => route.validate({ plan, rule }), { code: 'unknown_field' })
await assert.rejects(
  executeSeries({ ...ctx, scope: 'demo', transaction: () => assert.fail('preflight') }, 'create', {
    key: 'x',
    plan,
    rule,
  }),
  { code: 'unknown_field' },
)
emit({
  test: 'rule.exlude',
  nativePreview: result.occurrences.length,
  contract: 'unknown_field',
  create: 'unknown_field',
})
for (const limit of [1, 25, 100]) {
  let calls = 0
  const journal = waitlistJournal(
    {},
    {
      async list(where, sort, n) {
        assert.equal(n, 1)
        assert.equal(sort, 'queueRef')
        calls++
        return [
          {
            kind: 'waiting',
            body: { state: { status: 'waiting' } },
            queueRef: String(calls).padStart(64, '0'),
          },
        ]
      },
    },
  )
  assert.equal((await journal.page('', clock(), limit)).length, limit)
  assert.equal(calls, limit)
  emit({ test: 'waitlistPageFake', limit, calls })
}
for (const size of [1, 5, 20]) {
  const seed = catalog(size)
  const store = memoryStorage(seed)
  const resources = { anyOf: seed.resources.slice(0, size).map((r) => r.id) }
  let work,
    qualification = 0,
    policies = 0
  const api = createReserve({
    clock,
    storage: () => store,
    settings: { slotStepMinutes: 1 },
    policies: {
      booking: [
        {
          code: 'test_window',
          allowsSelection() {
            qualification++
            return true
          },
          allows() {
            policies++
            return false
          },
        },
      ],
    },
    observe(e) {
      work = e.query
    },
  }).forRequest({ principal: 'owner', scope: 'demo' })
  const range = { from: '2032-01-05', to: '2032-01-12' }
  for (const method of ['search', 'findPlans']) {
    qualification = policies = 0
    const start = performance.now()
    let outcome = 'empty'
    try {
      const result =
        method === 'search'
          ? await api.availability.search({
              range,
              serviceId: 'other',
              resources,
              projection: 'first',
            })
          : await api.availability.findPlans({
              steps: [{ id: 'a', serviceId: 'other', resources }],
              range,
              limit: 1,
            })
      assert.equal(result.length, 0)
    } catch (e) {
      if (method !== 'findPlans' || e.code !== 'narrow_range') throw e
      outcome = e.code
    }
    const ms = +(performance.now() - start).toFixed(2)
    if (method === 'search') assert.equal(policies, 421 * 7 * size)
    emit({ test: 'noOffer', size, method, ms, outcome, qualification, policies, work })
  }
}

import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
{
  const lower = '2032-01-11T09:00:00.000Z'
  const minimumNoticeMinutes = (Date.parse(lower) - clock()) / 60000
  const seed = catalog(20)
  const storage = memoryStorage(seed)
  const resources = { anyOf: seed.resources.slice(0, 20).map((r) => r.id) }
  let work
  const api = createReserve({
    clock,
    storage: () => storage,
    settings: { slotStepMinutes: 1 },
    policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes })] },
    observe(e) {
      work = e.query
    },
  }).forRequest({ principal: 'owner', scope: 'demo' })
  const range = { from: '2032-01-05', to: '2032-01-12' }
  for (const method of ['search', 'findPlans']) {
    let first
    for (const notBefore of [undefined, lower]) {
      let outcome
      try {
        const results =
          method === 'search'
            ? await api.availability.search({
                range,
                serviceId: 'other',
                resources,
                projection: 'first',
                notBefore,
              })
            : await api.availability.findPlans({
                steps: [{ id: 'a', serviceId: 'other', resources }],
                range,
                limit: 1,
                notBefore,
              })
        assert.equal(results[0].startTime, lower)
        if (first) assert.deepEqual(results, first)
        first = results
        outcome = results[0].startTime
      } catch (e) {
        if (method !== 'findPlans' || notBefore || e.code !== 'narrow_range') throw e
        outcome = e.code
      }
      emit({ test: 'realNotice', method, bound: !!notBefore, outcome, work })
    }
  }
}
