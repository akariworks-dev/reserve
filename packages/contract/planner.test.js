import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
import { webhooks } from '@akariworks/reserve-webhooks'
import { catalog, clock, query, stage } from './fixtures.ts'

const { range } = query
const first = { id: 'consultation', serviceId: 'visit', resources: { anyOf: ['staff1', 'staff0'] } }
const second = { id: 'scan', serviceId: 'other', resources: { allOf: ['staff0'] } }
const identity = { scope: 'clinic', principal: 'customer' }
function setup(seed = catalog(), settings = {}) {
  const store = memoryStorage(seed)
  const reserve = createReserve({ storage: () => store, clock, ...settings })
  return { reserve, store, api: reserve.forRequest(identity) }
}

test('one snapshot, ordered preferences, minimum and maximum waits, full-plan policy and atomic hold', async () => {
  const reads = []
  const { api, store } = setup(
    { ...catalog(), onRead: (name) => reads.push(name) },
    {
      policies: { booking: [{ code: 'bundle', allows: ({ steps }) => steps.length === 2 }] },
    },
  )
  const input = {
    range,
    steps: [first, { ...second, after: first.id, minGapMinutes: 15, maxGapMinutes: 30 }],
    constraints: { maxTotalDurationMinutes: 135 },
    limit: 3,
  }
  const offers = await api.availability.findPlans(input)
  assert.deepEqual(reads, ['services', 'resources', 'busy'])
  assert.deepEqual(
    offers.map((o) => o.plan.steps[0].resourceIds[0]),
    ['staff1', 'staff0', 'staff1'],
  )
  assert.equal(offers[0].startTime, stage.startTime)
  assert.equal(offers[0].endTime, '2032-01-05T11:15:00.000Z')
  for (const { plan } of offers)
    assert.deepEqual(await api.availability.evaluate({ plan }), { available: true })
  assert.deepEqual(
    await api.availability.findPlans({ ...input, constraints: { maxTotalDurationMinutes: 134 } }),
    [],
  )
  const { plan } = offers[0]
  const held = await api.holds.create({ plan, key: 'hold' })
  assert.equal((await store.claim(held.id)).lines.length, 3)
  await assert.rejects(api.holds.create({ plan: offers[1].plan, key: 'occupied' }), {
    code: 'slot_taken',
  })
  assert.equal(store.inspect().events.length, 1)
  await api.holds.convert({ id: held.id, revision: 1, key: 'convert' })
  assert.deepEqual((await api.bookings.get({ id: held.id })).plan, plan)
  assert.deepEqual(
    (await api.availability.findPlans({ ...input, excludeReservationId: held.id }))[0],
    offers[0],
  )
})

test('parallel appointments compete for required pools, serial appointments respect buffers', async () => {
  const same = { ...second, serviceId: 'visit' }
  const steps = [first, { ...same, parallelWith: first.id }]
  assert.deepEqual(await setup().api.availability.findPlans({ steps, range }), [])
  const seed = catalog()
  seed.resources.at(-1).quantity = 2
  const { api } = setup(seed)
  const [offer] = await api.availability.findPlans({ steps, range })
  assert.equal(offer.plan.steps[1].startTime, offer.startTime)
  await api.bookings.create({ plan: offer.plan, key: 'both' })
  const buffered = catalog()
  buffered.services[0].bufferTimeAfter = 10
  const { api: other } = setup(buffered)
  assert.deepEqual(
    await other.availability.findPlans({ range, steps: [first, { ...same, maxGapMinutes: 5 }] }),
    [],
  )
  const [next] = await other.availability.findPlans({ range, steps: [first, same] })
  assert.equal(next.endTime, '2032-01-05T11:15:00.000Z')
})

test('planner rejects invalid graphs and work exhaustion explicitly', async () => {
  const { api } = setup()
  for (const steps of [
    [],
    [first, first],
    [{ ...first, after: second.id }, second],
    [first, { ...second, parallelWith: first.id, after: first.id }],
    [first, { ...second, maxGapMinutes: -1 }],
    [first, { ...second, maxGapMinutes: 1, minGapMinutes: 2 }],
    [first, { ...second, parallelWith: first.id, minGapMinutes: 0 }],
    [first, { ...second, resources: { allOf: [] } }],
    [{ ...first, role: 'provider' }],
  ])
    await assert.rejects(api.availability.findPlans({ range, steps }), { status: 400 })
  for (const projection of ['slots', '', null, false, {}])
    await assert.rejects(api.availability.findPlans({ range, steps: [first], projection }), {
      status: 400,
      code: 'invalid_projection',
    })
  const dense = setup(catalog(), {
    settings: { slotStepMinutes: 1 },
    policies: { booking: [{ code: 'closed', allows: () => false }] },
  })
  await assert.rejects(
    dense.api.availability.findPlans({
      range: { from: range.from, to: '2032-04-01' },
      steps: [first],
    }),
    { status: 413, code: 'narrow_range' },
  )
})

test('plan search preserves both real times on a repeated Warsaw clock hour', async () => {
  const seed = catalog()
  const date = '2027-10-31'
  seed.resources[0].schedules = [
    { scheduleType: 'manual', manualSlots: [{ date, startTime: '02:15', endTime: '02:45' }] },
  ]
  seed.services[1].duration = 15
  const { reserve } = setup(seed, { clock: () => Date.parse('2027-10-01') })
  const api = reserve.forRequest({ ...identity, timezone: 'Europe/Warsaw' })
  const offers = await api.availability.findPlans({
    range: { from: date, to: '2027-11-01' },
    steps: [second],
  })
  assert.deepEqual(await api.availability.findPlans({
    range: { from: date, to: '2027-11-01' },
    steps: [second],
    projection: 'starts',
  }), offers)
  assert.equal(offers[0].startTime, '2027-10-31T00:15:00.000Z')
  assert.equal(offers[4].startTime, '2027-10-31T01:15:00.000Z')
  for (const { plan } of offers)
    assert.equal((await api.availability.evaluate({ plan })).available, true)
})

test('booking window plugin guards reads and writes, duplicate registrations fail at startup', async () => {
  const plugin = { name: 'clinic', policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 60 })] } }
  const { api } = setup(catalog(), {
    plugins: [plugin],
    clock: () => Date.parse(stage.startTime) - 59 * 60000,
  })
  const request = { range, steps: [first] }
  const [offer] = await api.availability.findPlans(request)
  assert.equal(offer.startTime, '2032-01-05T09:15:00.000Z')
  const [early] = await setup().api.availability.findPlans(request)
  await assert.rejects(api.bookings.create({ plan: early.plan, key: 'early' }), {
    code: 'policy_denied',
  })
  assert.throws(() => setup(catalog(), { plugins: [plugin, plugin] }), { code: 'duplicate_plugin' })
  assert.throws(() => setup(catalog(), { plugins: [plugin], policies: plugin.policies }), /unique/)
})

test('signed webhook uses committed events only and a stable key on retry', async () => {
  const requests = []
  const secret = 'fixture-webhook-secret'
  const plugin = webhooks({
    endpoint: 'https://example.test/events',
    secret,
    fetch: async (_, init) => {
      requests.push(init)
      return new Response(null, { status: requests.length === 1 ? 503 : 204 })
    },
  })
  const { api, store, reserve } = setup(catalog(), { plugins: [plugin] })
  const [offer] = await api.availability.findPlans({ range, steps: [first] })
  await api.bookings.create({ plan: offer.plan, key: 'visit' })
  assert.equal(requests.length, 0)
  const input = { scope: identity.scope, event: store.inspect().events[0] }
  await assert.rejects(reserve.outbox.dispatch(input), /503/)
  await reserve.outbox.dispatch(input)
  const [one, two] = requests
  assert.deepEqual(one.headers, two.headers)
  assert.equal(one.redirect, 'error')
  assert.equal(one.headers['Idempotency-Key'], JSON.parse(one.body).deliveryId)
  assert.equal(
    one.headers['X-Reserve-Signature'],
    'sha256=' + createHmac('sha256', secret).update(one.body).digest('hex'),
  )
  assert.throws(() => webhooks({ endpoint: 'http://example.test/events', secret }), /HTTPS/)
})

test('a dense quarter returns its ordered prefix from one snapshot within the work budget', async () => {
  const reads = []
  const { api } = setup(
    { ...catalog(), onRead: (name) => reads.push(name) },
    {
      settings: { slotStepMinutes: 1 },
    },
  )
  const input = {
    range: { from: range.from, to: '2032-04-01' },
    steps: [first, { ...second, maxGapMinutes: 0 }],
    limit: 4,
  }
  const plans = await api.availability.findPlans(input)
  assert.deepEqual(reads, ['services', 'resources', 'busy'])
  assert.deepEqual(
    plans.map((o) => o.plan.steps[0].resourceIds[0]),
    ['staff1', 'staff0', 'staff1', 'staff0'],
  )
  assert.deepEqual(plans, await api.availability.findPlans({ ...input, range }))
  for (const { plan } of plans)
    assert.deepEqual(await api.availability.evaluate({ plan }), { available: true })
})

test('backtracking reuses earlier choices and crosses dates without losing the next window', async () => {
  const { api } = setup(catalog(), { settings: { slotStepMinutes: 60 } })
  const steps = [first, { ...second, minGapMinutes: 16 * 60, maxGapMinutes: 16 * 60 }]
  const input = { range: { from: range.from, to: '2032-01-08' }, steps, limit: 10 }
  const offers = await api.availability.findPlans(input)
  assert.deepEqual(
    offers.map((o) => o.startTime),
    [5, 5, 6, 6].map((d) => '2032-01-0' + d + 'T16:00:00.000Z'),
  )
  assert.deepEqual(
    offers.map((o) => o.plan.steps[1].startTime),
    [6, 6, 7, 7].map((d) => '2032-01-0' + d + 'T09:00:00.000Z'),
  )
  assert.deepEqual(await api.availability.findPlans({ ...input, limit: 3 }), offers.slice(0, 3))
})

test('empty dependency windows skip unrelated teams but retain equal-time choices after a veto', async () => {
  const seed = catalog(6)
  for (const shift of seed.resources[5].schedules[0].recurringSlots) shift.startTime = '16:00'
  const events = []
  const { api } = setup(seed, {
    observe: (e) => events.push(e),
    policies: { booking: [{ code: 'team', allows: ({ steps }) => steps[1].resourceIds[0] === 'staff3' }] },
  })
  const steps = [
    { id: 'anchor', serviceId: 'visit', resources: { allOf: ['staff0'] } },
    {
      id: 'team',
      serviceId: 'other',
      resources: { anyOf: ['staff1', 'staff2', 'staff3', 'staff4'] },
      parallelWith: 'anchor',
    },
    {
      id: 'last',
      serviceId: 'other',
      resources: { allOf: ['staff5'] },
      after: 'anchor',
      maxGapMinutes: 0,
    },
  ]
  const [offer] = await api.availability.findPlans({ range, steps, limit: 1 })
  assert.equal(offer.startTime, '2032-01-05T15:00:00.000Z')
  assert.equal(offer.plan.steps[1].resourceIds[0], 'staff3')
  assert.equal(events.length, 1)
  const { query: work } = events[0]
  assert.equal(work.kind, 'planner')
  assert.equal(work.stop, 'limit')
  assert.equal(work.prunedBranches, 24)
  assert.equal(work.evaluations, 3)
  assert.equal(work.combinations, 55)
  assert(Object.isFrozen(work))
  assert.deepEqual(await api.availability.evaluate({ plan: offer.plan }), { available: true })
})

test('a joint conflict cannot eliminate a parallel team that leaves the required resource free', async () => {
  const { api } = setup()
  const steps = [
    { id: 'anchor', serviceId: 'visit', resources: { allOf: ['staff0'] } },
    { id: 'team', serviceId: 'other', resources: { anyOf: ['staff1', 'staff0'] }, after: 'anchor' },
    {
      id: 'last',
      serviceId: 'other',
      resources: { allOf: ['staff1'] },
      after: 'anchor',
      maxGapMinutes: 0,
    },
  ]
  const [offer] = await api.availability.findPlans({ range, steps, limit: 1 })
  assert.equal(offer.plan.steps[1].resourceIds[0], 'staff0')
  assert.equal(offer.plan.steps[1].startTime, offer.plan.steps[2].startTime)
})
