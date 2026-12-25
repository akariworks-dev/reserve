import assert from 'node:assert/strict'
import test from 'node:test'
import { createReserve, type ReserveOptions, type ReserveObservation } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query } from './fixtures.ts'

const { range } = query
const actor = { scope: 'clinic', principal: 'tester' }
function setup(seed: ReturnType<typeof catalog>, options: Pick<ReserveOptions, 'definitions' | 'settings' | 'plugins' | 'policies'> = {}) {
  const store = memoryStorage(seed)
  const events: Extract<ReserveObservation, { kind: 'operation' }>[] = []
  const reserve = createReserve({
    clock,
    storage: () => store,
    observe: e => { if (e.kind === 'operation') events.push(e) },
    ...options,
  })
  return {
    api: reserve.forRequest({ ...actor, offering: options.definitions?.[0].id }),
    store,
    events,
    reserve,
  }
}
function team(index: number, n: number) {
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
  assert.equal(events.at(-1)?.query?.evaluations, 10)
  assert.equal(events.at(-1)?.query?.stop, 'limit')
  for (const [i, offer] of offers.entries()) {
    assert.equal(Date.parse(offer.startTime), Date.parse(plans[0].startTime) + i * 900000)
    assert.deepEqual(
      offer.plan.steps.map((s) => s.resourceIds[0]),
      ['staff0', 'staff10'],
    )
  }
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
  const initial = team(0, 2)
  const steps = [
    initial,
    { resources: initial.resources, serviceId: initial.serviceId, id: 'peer', parallelWith: 'step0' },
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
  const calls: number[] = []
  const qualified = ({ index, resourceIds }: { index: number; resourceIds: readonly string[] }) => resourceIds[0] === 'staff' + ((index + 1) * 32 - 1)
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
  assert.equal(events[0].query?.evaluations, 1)
  // Each cursor starts directly at its earliest possible appointment.
  assert.equal(events[0].query?.candidates, 3)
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
  const request = (who: string) =>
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
    if (reason === 'pool') seed.resources.at(-1)!.serviceAccess = 'none'
    if (reason === 'guests') seed.resources[1].capacityMode = 'per-guest'
    const { api, events } = setup(seed)
    const steps = [
      { id: 'one', serviceId: 'visit', resources: { allOf: ['staff0', 'staff1'] }, guestCount: 2 },
    ]
    assert.deepEqual(await api.availability.findPlans({ range, steps }), [], reason)
    assert.equal(events[0].query?.candidates, 0, reason)
  }
})

test('dense Warsaw and UTC plans stop after the first preferred start within budget', async () => {
  for (const timezone of ['Europe/Warsaw', 'UTC']) {
    const { reserve, events } = setup(catalog(100), { settings: { slotStepMinutes: 1 } })
    const { availability } = reserve.forRequest({ ...actor, timezone })
    const resources = { anyOf: Array.from({ length: 100 }, (_, i) => 'staff' + (99 - i)) }
    const input = {
      range: { from: range.from, to: '2032-01-07' },
      steps: [{ id: 'visit', serviceId: 'visit', resources }],
      limit: 1,
    }
    const [offer] = await availability.findPlans(input)
    const work = events[0].query
    assert.ok(work?.kind === 'planner')
    assert.equal(work.stop, 'limit')
    assert.equal(work.evaluations, 1)
    assert.ok(work.candidates <= 200)
    assert.deepEqual(offer.plan.steps[0].resourceIds, ['staff99'])
    const [first] = await availability.search({ serviceId: 'visit', resources, range: input.range, projection: 'first' })
    assert.deepEqual(offer.plan, first.plan)
  }
})

test('merging staggered and tied shifts preserves search order across the Warsaw fold', async () => {
  const seed = catalog(4)
  const range = { from: '2032-10-30', to: '2032-11-01' }
  for (const [i, startTime] of ['01:30', '02:00', '01:00', '02:00'].entries()) {
    seed.resources[i].schedules = [{
      scheduleType: 'manual',
      manualSlots: [range.from, '2032-10-31'].map(date => ({ date, startTime, endTime: '04:00' })),
    }]
  }
  const { reserve } = setup(seed, { settings: { slotStepMinutes: 30 } })
  const { availability } = reserve.forRequest({ ...actor, timezone: 'Europe/Warsaw' })
  const resources = { anyOf: ['staff3', 'staff1', 'staff0', 'staff2'] }
  const serviceId = 'visit'
  const slots = await availability.search({ range, resources, serviceId })
  const plans = await availability.findPlans({
    range, steps: [{ id: 'visit', serviceId, resources }], limit: 100,
  })
  assert.ok(slots.length > 30 && slots.length < 100)
  assert.deepEqual(plans.map(p => p.plan), slots.map(s => s.plan))
})

test('a late dependency seeks to its first possible grid point before spending the budget', async () => {
  const { reserve, events } = setup(catalog(100), { settings: { slotStepMinutes: 1 } })
  const { availability } = reserve.forRequest({ ...actor, timezone: 'Europe/Warsaw' })
  const [offer] = await availability.findPlans({
    range: { from: range.from, to: '2032-01-08' }, limit: 1,
    steps: [
      team(0, 1),
      { ...team(0, 100), id: 'later', serviceId: 'visit', minGapMinutes: 2820, maxGapMinutes: 2820 },
    ],
  })
  assert.equal(offer.plan.steps[1].startTime, '2032-01-07T08:00:00.000Z')
  assert.ok(events[0].query!.candidates <= 102)
  assert.deepEqual(await availability.evaluate({ plan: offer.plan }), { available: true })
})

test('infeasible durations and gaps require no grid, parallel visits share elapsed time', async () => {
  const { api, events } = setup(catalog(100), { settings: { slotStepMinutes: 1 } })
  const dense = { from: range.from, to: '2032-01-08' }
  const first = { ...team(0, 100), serviceId: 'visit' }
  const second = team(1, 1)
  for (const [steps, maxTotalDurationMinutes] of [
    [[first], 59],
    [[first, { ...second, minGapMinutes: 15, maxGapMinutes: 15 }], 134],
  ] as const) {
    assert.deepEqual(await api.availability.findPlans({
      range: dense, steps: [...steps], constraints: { maxTotalDurationMinutes },
    }), [])
    assert.equal(events.at(-1)?.query?.candidates, 0)
  }
  const [offer] = await api.availability.findPlans({
    range, steps: [first, { ...second, maxGapMinutes: undefined, parallelWith: first.id }],
    limit: 1, constraints: { maxTotalDurationMinutes: 60 },
  })
  assert.equal(offer.startTime, offer.plan.steps[1].startTime)
})

test('a server span still applies when the request supplies a looser graph', async () => {
  const resources = { allOf: ['staff0'] }
  const { api, events } = setup(catalog(), { definitions: [{
    id: 'pair', version: 1, maxTotalDurationMinutes: 125,
    steps: [
      { key: 'a', serviceId: 'other', resources },
      { key: 'b', serviceId: 'other', resources, minGapMinutes: 10 },
    ],
  }] })
  const steps = ['a', 'b'].map(id => ({ id, serviceId: 'other', resources }))
  assert.deepEqual(await api.availability.findPlans({ range, steps }), [])
  assert.equal(events[0].query?.candidates, 0)
})

test('selection vetoes run once per group before search generates slots', async () => {
  let calls = 0
  const { api, events } = setup(catalog(), { policies: { booking: [{
    code: 'staff', allowsSelection: () => { calls++; return false }, allows: () => true,
  }] } })
  assert.deepEqual(await api.availability.search({ ...query, projection: 'summary' }), [
    { date: range.from, slotCount: 0, firstAvailableAt: null },
  ])
  assert.equal(calls, 2)
  assert.equal(events[0].query?.candidates, 0)
})

test('a later sibling can free an earlier parent slot when the planner backtracks', async () => {
  const { api } = setup(catalog(3), { settings: { slotStepMinutes: 60 } })
  const step = (id: string, staff: string) => ({ id, serviceId: 'other', resources: { allOf: [staff] } })
  const offers = await api.availability.findPlans({
    range, limit: 2,
    steps: [
      step('root', 'staff0'),
      { ...step('sibling', 'staff1'), maxGapMinutes: 60 },
      { ...step('parent', 'staff1'), after: 'root', maxGapMinutes: 60 },
      { ...step('child', 'staff2'), maxGapMinutes: 0 },
    ],
  })
  assert.deepEqual(offers.map(o => o.plan.steps.map(s => s.startTime.slice(11, 16))), [
    ['09:00', '10:00', '11:00', '12:00'],
    ['09:00', '11:00', '10:00', '11:00'],
  ])
})

test('full-day lower bounds never assume a fixed 24-hour duration', async () => {
  const seed = catalog()
  Object.assign(seed.services[0], { durationType: 'full-day', duration: 1440 })
  const { api } = setup(seed)
  const [offer] = await api.availability.findPlans({
    range, steps: [{ id: 'day', serviceId: 'visit', resources: query.resources }],
    constraints: { maxTotalDurationMinutes: 15 * 60 },
  })
  assert.equal(offer.endTime, '2032-01-05T23:59:59.999Z')
  assert.deepEqual(await api.availability.evaluate({ plan: offer.plan }), { available: true })
})

test('summary shares only mandatory capacity failures within a day and snapshot', async () => {
  const seed = catalog()
  seed.services[0].bufferTimeAfter = 10
  const { api, store, events } = setup(seed, { settings: { slotStepMinutes: 60 } })
  const at = Date.parse('2032-01-05T09:00Z')
  const rows = [
    { resource: 'pool', units: 1, blockedStart: at + 3600000, blockedEnd: at + 5400000 },
    { resource: 'staff0', units: 1, blockedStart: at + 7200000, blockedEnd: at + 9000000 },
  ]
  store.busy = async () => rows
  const input = { ...query, projection: 'summary' as const }
  assert.deepEqual(await api.availability.search(input), [
    { date: range.from, firstAvailableAt: '2032-01-05T11:00:00.000Z', slotCount: 6 },
  ])
  assert.equal(events.at(-1)?.query?.evaluations, 9)
  rows.pop()
  await api.availability.search(input)
  assert.equal(events.at(-1)?.query?.candidates, 8)
  rows.pop()
  assert.equal((await api.availability.search(input))[0].slotCount, 8)
})

test('intersected windows retry the later parent even when the request depends on the root', async () => {
  const steps = ['a', 'b', 'c'].map((id, i) => ({
    id, serviceId: 'other', resources: { allOf: ['staff' + i] },
  }))
  const [a, b, c] = steps
  const { api, events } = setup(catalog(3), {
    settings: { slotStepMinutes: 60 },
    definitions: [{ id: 'triple', version: 1, steps: steps.map(({ id, ...step }) => ({
      ...step, key: id, ...(id === 'c' ? { parallelWith: 'b' } : {}),
    })) }],
  })
  const [offer] = await api.availability.findPlans({
    range, limit: 1, steps: [a, b, { ...c, after: 'a', minGapMinutes: 60, maxGapMinutes: 60 }],
  })
  assert.deepEqual(offer.plan.steps.map(s => s.startTime.slice(11, 16)), ['09:00', '11:00', '11:00'])
  const work = events.at(-1)?.query
  assert.ok(work?.kind === 'planner')
  assert.equal(work.combinations, 4)
})

test('partial capacity rolls back a team when the final pool fails under concurrent demand', async () => {
  const seed = catalog(4)
  const pool = seed.resources.at(-1)!
  pool.quantity = 3
  pool.capacityMode = 'per-guest'
  const { api, store } = setup(seed, { settings: { slotStepMinutes: 30 } })
  const start = Date.parse('2032-01-05T09:00Z')
  store.busy = async () => [{
    resource: 'pool', units: 1, blockedStart: start, blockedEnd: start + 3600000,
  }]
  const step = (id: string, staff: string, guestCount: number) => ({
    id, serviceId: 'visit', guestCount, resources: { allOf: [staff] },
  })
  // Each step fits alone. At 09:00 and 09:30 the second step must undo both its
  // staff and pool allocations. The same staff is needed on the next branch.
  const steps = [
    step('a', 'staff0', 2),
    { ...step('b', 'staff1', 1), parallelWith: 'a' },
    { ...step('c', 'staff1', 2), maxGapMinutes: 0 },
    { ...step('d', 'staff2', 1), parallelWith: 'c' },
  ]
  const plans = await api.availability.findPlans({ range, steps, limit: 100 })
  assert.deepEqual(plans.map(p => p.startTime.slice(11, 16)), [
    '10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '13:00', '13:30', '14:00', '14:30', '15:00',
  ])
  for (const { plan } of plans) assert.equal((await api.availability.evaluate({ plan })).available, true)
})

test('a late second step advances fixed roots to the inclusive gap boundary and keeps ties', async () => {
  const { api, store, events } = setup(catalog(4), { settings: { slotStepMinutes: 5 } })
  const at = (time: string) => Date.parse(range.from + 'T' + time + 'Z')
  store.busy = async () => [{
    resource: 'staff3', units: 1, blockedStart: at('09:00'), blockedEnd: at('15:00'),
  }]
  const steps = [
    { id: 'a', serviceId: 'other', resources: { anyOf: ['staff2', 'staff1', 'staff0'] } },
    { id: 'b', serviceId: 'other', resources: { allOf: ['staff3'] }, maxGapMinutes: 30 },
  ]
  const offers = await api.availability.findPlans({ range, steps, limit: 3 })
  assert.deepEqual(offers.map(o => o.plan.steps[0].resourceIds[0]), ['staff2', 'staff1', 'staff0'])
  for (const offer of offers) {
    assert.equal(Date.parse(offer.startTime), at('13:30'))
    assert.equal(Date.parse(offer.plan.steps[1].startTime), at('15:00'))
  }
  const work = events[0].query
  assert.ok(work?.kind === 'planner')
  assert.equal(work.combinations, 7)
})

test('the total span reserves time for a later step and its gap across parallel siblings', async () => {
  const seed = catalog(4)
  for (const shift of seed.resources[3].schedules[0].recurringSlots!) shift.startTime = '16:00'
  const { api, events } = setup(seed, { settings: { slotStepMinutes: 5 } })
  const steps = [
    team(0, 1),
    { ...team(1, 1), maxGapMinutes: undefined },
    { ...team(2, 1), maxGapMinutes: undefined, parallelWith: 'step1' },
    { ...team(3, 1), minGapMinutes: 15, maxGapMinutes: undefined },
  ]
  const [offer] = await api.availability.findPlans({
    range, steps, limit: 1, constraints: { maxTotalDurationMinutes: 195 },
  })
  assert.deepEqual(offer.plan.steps.map(s => s.startTime.slice(11, 16)), ['13:45', '14:45', '14:45', '16:00'])
  const work = events[0].query
  assert.ok(work?.kind === 'planner')
  assert.ok(work.combinations < 200)
})

test('root cursors cross a closed day without spending the budget on unreachable minutes', async () => {
  const seed = catalog(101)
  const date = '2032-01-07'
  seed.resources[100].schedules = [{
    scheduleType: 'manual', manualSlots: [{ date, startTime: '15:00', endTime: '17:00' }],
  }]
  const { reserve, events } = setup(seed, { settings: { slotStepMinutes: 1 } })
  for (const timezone of ['UTC', 'Europe/Warsaw']) {
    const { availability } = reserve.forRequest({ ...actor, timezone })
    const offers = await availability.findPlans({
      range: { from: range.from, to: '2032-01-08' }, limit: 2,
      steps: [
        { ...team(0, 100), serviceId: 'visit' },
        { id: 'later', serviceId: 'other', resources: { allOf: ['staff100'] }, maxGapMinutes: 0 },
      ],
    })
    const work = events.at(-1)?.query
    assert.ok(work?.kind === 'planner')
    assert.ok(work.candidates <= 305)
    assert.deepEqual(offers.map(o => o.plan.steps[0].resourceIds[0]), ['staff0', 'staff1'])
    const hour = timezone === 'UTC' ? '14' : '13'
    assert.equal(offers[0].startTime, date + 'T' + hour + ':00:00.000Z')
    assert.equal(offers[1].startTime, offers[0].startTime)
    assert.deepEqual(await availability.evaluate({ plan: offers[0].plan }), { available: true })
  }
})

test('resuming a split shift preserves its grid, buffers and preference among tied heads', async () => {
  const seed = catalog(4)
  const date = range.from
  for (const [i, startTime] of ['12:03', '12:03', '12:05'].entries()) {
    seed.resources[i].schedules = [{ scheduleType: 'manual', manualSlots: [
      { date, startTime: '09:00', endTime: '11:00' },
      { date, startTime, endTime: '17:00' },
    ] }]
  }
  seed.resources[3].schedules = [{ scheduleType: 'manual', manualSlots: [
    { date, startTime: '15:00', endTime: '17:00' },
  ] }]
  seed.services[0].bufferTimeBefore = 3
  const { api, store } = setup(seed, { settings: { slotStepMinutes: 10 } })
  store.busy = async () => [{
    resource: 'staff2', units: 1,
    blockedStart: Date.parse(date + 'T13:40Z'), blockedEnd: Date.parse(date + 'T13:53Z'),
  }]
  const offers = await api.availability.findPlans({
    range, limit: 3, steps: [
      { id: 'a', serviceId: 'visit', resources: { anyOf: ['staff2', 'staff1', 'staff0'] } },
      { id: 'b', serviceId: 'other', resources: { allOf: ['staff3'] }, maxGapMinutes: 10 },
    ],
  })
  assert.deepEqual(offers.map(o => [o.startTime.slice(11, 16), o.plan.steps[0].resourceIds[0]]), [
    ['13:53', 'staff1'], ['13:53', 'staff0'], ['14:03', 'staff1'],
  ])
})

test('a moving second-step window releases old candidates and retains equal-time retries', async () => {
  const { api, events } = setup(catalog(3), {
    settings: { slotStepMinutes: 1 },
    policies: { booking: [{
      code: 'late', allows: ({ steps }) => steps[0].resourceIds[0] === 'staff1' &&
        steps[0].startTime.slice(11, 16) === '13:30',
    }] },
  })
  const [offer] = await api.availability.findPlans({
    range, limit: 1, steps: [
      team(0, 2),
      { id: 'b', serviceId: 'other', resources: { allOf: ['staff2'] }, parallelWith: 'step0' },
    ],
  })
  assert.equal(offer.startTime, range.from + 'T13:30:00.000Z')
  assert.deepEqual(offer.plan.steps[0].resourceIds, ['staff1'])
  const work = events[0].query
  assert.ok(work?.kind === 'planner')
  assert.equal(work.evaluations, 542)
  assert.ok(work.maxIndexRows && work.maxIndexRows <= 256)
})
