import assert from 'node:assert/strict'
import test from 'node:test'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query } from './fixtures.js'

const { range } = query
const actor = { scope: 'clinic', principal: 'tester' }
function setup(seed, options = {}) {
  const store = memoryStorage(seed)
  const events = []
  const reserve = createReserve({
    clock,
    storage: () => store,
    observe: (e) => events.push(e),
    ...options,
  })
  return {
    api: reserve.forRequest({ ...actor, offering: options.definitions?.[0].id }),
    store,
    events,
    reserve,
  }
}
function team(index, n) {
  return {
    id: 'step' + index,
    serviceId: 'other',
    resources: { anyOf: Array.from({ length: n }, (_, i) => 'staff' + (index * n + i)) },
    ...(index ? { maxGapMinutes: 0 } : {}),
  }
}

test('distinct starts count complete plans before limit, preserving default preference', async () => {
  const { api, events } = setup(catalog(20))
  const input = { range, steps: [team(0, 10), team(1, 10)] }
  const plans = await api.availability.findPlans({ ...input, limit: 100 })
  assert.equal(plans.length, 100)
  assert.equal(new Set(plans.map((o) => o.startTime)).size, 1)
  assert.deepEqual(
    await api.availability.findPlans({ ...input, projection: 'plans' }),
    plans.slice(0, 10),
  )
  const offers = await api.availability.findPlans({ ...input, projection: 'starts' })
  assert.deepEqual(offers[0], plans[0])
  assert.equal(offers.length, 10)
  assert.equal(events.at(-1).query.evaluations, 10)
  assert.equal(events.at(-1).query.stop, 'limit')
  for (const [i, offer] of offers.entries()) {
    assert.equal(Date.parse(offer.startTime), Date.parse(plans[0].startTime) + i * 900000)
    assert.deepEqual(
      offer.plan.steps.map((s) => s.resourceIds[0]),
      ['staff0', 'staff10'],
    )
  }
  for (const projection of ['slots', '', null, false, {}])
    await assert.rejects(api.availability.findPlans({ ...input, projection }), {
      status: 400,
      code: 'invalid_projection',
    })
})

test('starts match deduplication of exhaustive results after veto, parallel conflict and later choices', async () => {
  const { api } = setup(catalog(4), {
    settings: { slotStepMinutes: 60 },
    policies: {
      booking: [
        {
          code: 'pair',
          allows: ({ steps }) =>
            steps.length === 3 &&
            steps[0].resourceIds[0] === 'staff1' &&
            steps[2].resourceIds[0] === 'staff3',
        },
      ],
    },
  })
  const steps = [
    team(0, 2),
    { ...team(0, 2), id: 'peer', parallelWith: 'step0' },
    { ...team(1, 2), after: 'step0', maxGapMinutes: 60 },
  ]
  const all = await api.availability.findPlans({ range, steps, limit: 100 })
  assert.ok(all.length > 7 && all.length < 100)
  const unique = all.filter((o, i) => o.startTime !== all[i - 1]?.startTime)
  assert.equal(unique.length, 7)
  const offers = await api.availability.findPlans({
    range,
    steps,
    projection: 'starts',
    limit: 100,
  })
  assert.deepEqual(offers, unique)
  assert.deepEqual(
    await api.availability.findPlans({
      range,
      steps,
      projection: 'starts',
      notBefore: unique[2].startTime,
      limit: 2,
    }),
    unique.slice(2, 4),
  )
})

test('three groups of 32 qualify before expansion, without evaluating partial plans', async () => {
  const calls = []
  const qualified = ({ index, resourceIds }) => resourceIds[0] === 'staff' + ((index + 1) * 32 - 1)
  const { api, events } = setup(catalog(96), {
    plugins: [
      {
        name: 'staffing',
        policies: {
          booking: [
            {
              code: 'skills',
              allowsSelection: (selection) => {
                assert.ok(Object.isFrozen(selection) && Object.isFrozen(selection.resourceIds))
                calls.push(selection.index)
                return qualified(selection)
              },
              allows: ({ steps }) =>
                steps.length === 3 && steps.every((step, index) => qualified({ ...step, index })),
            },
          ],
        },
      },
    ],
  })
  const steps = [0, 1, 2].map((i) => team(i, 32))
  const [offer] = await api.availability.findPlans({ range, steps, projection: 'starts', limit: 1 })
  assert.equal(offer.startTime, '2032-01-05T09:00:00.000Z')
  assert.deepEqual(
    offer.plan.steps.map((s) => s.resourceIds[0]),
    ['staff31', 'staff63', 'staff95'],
  )
  assert.equal(events[0].query.evaluations, 1)
  assert.equal(events[0].query.candidates, 87)
  assert.equal(calls.length, 96 + 3)
  assert.deepEqual(await api.availability.evaluate({ plan: offer.plan }), { available: true })
})

test('request qualifications never alter shared definitions or authorize a later write', async () => {
  const { reserve, store } = setup(catalog(), {
    definitions: [
      {
        id: 'check',
        version: 1,
        steps: [{ key: 'one', serviceId: 'visit', resources: query.resources }],
      },
    ],
  })
  const request = (who) =>
    reserve.forRequest({
      ...actor,
      offering: 'check',
      policies: {
        booking: [
          {
            code: 'skills',
            allows: () => true,
            allowsSelection: ({ resourceIds, serviceId }) =>
              serviceId === 'visit' && resourceIds.includes(who),
          },
        ],
      },
    })
  const [one, two] = await Promise.all(
    ['staff0', 'staff1'].map((id) =>
      request(id).availability.findPlans({ range, projection: 'starts', limit: 1 }),
    ),
  )
  const plan = one[0].plan
  assert.deepEqual(plan.steps[0].resourceIds, ['staff0'])
  assert.deepEqual(two[0].plan.steps[0].resourceIds, ['staff1'])
  const denied = request('staff1')
  assert.deepEqual(await denied.availability.evaluate({ plan }), {
    available: false,
    reason: 'policy_denied',
  })
  await assert.rejects(denied.bookings.create({ plan, key: 'direct' }), { code: 'policy_denied' })
  await assert.rejects(denied.holds.create({ plan, key: 'hold' }), { code: 'policy_denied' })
  assert.equal(store.inspect().events.length, 0)
  const held = await request('staff0').holds.create({ plan, key: 'hold' })
  await assert.rejects(denied.holds.convert({ id: held.id, revision: held.revision, key: 'buy' }), {
    code: 'policy_denied',
  })
  assert.equal(store.inspect().events.length, 1)
})

test('catalog eligibility rejects entire teams, mandatory pools and insufficient guest capacity before slots', async () => {
  for (const reason of ['inactive', 'wrong_service', 'pool', 'guests']) {
    const seed = catalog()
    if (reason === 'inactive') seed.resources[1].active = false
    if (reason === 'wrong_service')
      Object.assign(seed.resources[1], { serviceAccess: 'selected', services: ['other'] })
    if (reason === 'pool') seed.resources.at(-1).serviceAccess = 'none'
    if (reason === 'guests') seed.resources[1].capacityMode = 'per-guest'
    const { api, events } = setup(seed)
    const steps = [
      { id: 'one', serviceId: 'visit', resources: { allOf: ['staff0', 'staff1'] }, guestCount: 2 },
    ]
    assert.deepEqual(await api.availability.findPlans({ range, steps }), [], reason)
    assert.equal(events[0].query.candidates, 0, reason)
  }
})

test('selection policies reject asynchronous results and invalid configuration', async () => {
  const policy = { code: 'skills', allows: () => true }
  assert.throws(() => setup(catalog(), { policies: { booking: [{ ...policy, allowsSelection: 42 }] } }), {
    code: 'invalid_policy',
  })
  const { api, events } = setup(catalog(), {
    policies: { booking: [{ ...policy, allowsSelection: async () => false }] },
  })
  await assert.rejects(
    api.availability.findPlans({ range, steps: [team(0, 2)] }),
    /Booking policy failed/,
  )
  assert.equal(events[0].reason, 'policy_failure')
  assert.equal(events[0].policy, 'skills')
})
