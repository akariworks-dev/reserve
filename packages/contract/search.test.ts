import assert from 'node:assert/strict'
import test from 'node:test'
import { prepare, prepareSeriesRequest, snapshot } from '@akariworks/reserve/series-support'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, visits } from './fixtures.ts'

test('search rejects missing list items before matching resources', async () => {
  const { availability } = createReservationEngine({ storage: memoryStorage(catalog()), actor: 'owner', clock })
  const { range, serviceId } = query
  const sparse = Array<never>(1)
  for (const selection of [{ resources: { anyOf: sparse } }, { resources: { allOf: sparse } }, { alternatives: sparse }]) {
    await assert.rejects(availability.search({ range, serviceId, ...selection }), { code: 'invalid_input', status: 400 })
  }
})

test('anyOf ranks candidates but only the chosen resource counts toward the plan limit', async () => {
  const { availability } = createReservationEngine({ storage: memoryStorage(catalog(16)), actor: 'owner', clock })
  const { range, serviceId } = query
  const staff = Array.from({ length: 16 }, (_, i) => 'staff' + (15 - i))
  const first = { id: 'a', serviceId, resources: { anyOf: staff } }
  const team = (allOf: string[]) => ({ id: 'b', serviceId, resources: { allOf } })
  const find = (allOf: string[]) => availability.findPlans({ range, steps: [first, team(allOf)], limit: 1 })
  const members = staff.slice(1)
  const [offer] = await find(members)
  assert.deepEqual(offer.plan.steps[0].resourceIds, ['staff15'])
  assert.deepEqual(offer.plan.steps[1].resourceIds, staff.slice(1).sort())
  assert.deepEqual(members, staff.slice(1))
  await assert.rejects(find(staff), { code: 'too_many_resources' })
})

test('fixed alternatives match exact checks, including vetoes, buffered pools and both DST shifts', async () => {
  const seed = catalog(4)
  Object.assign(seed.services[0], {
    durationOverride: { min: 30, max: 60 }, bufferTimeBefore: 10, bufferTimeAfter: 5,
  })
  const [a, b, inactive, wrongService, pool] = seed.resources
  inactive.active = false
  wrongService.services = ['other']
  pool.capacityMode = 'per-guest'
  pool.quantity = 2
  pool.services = ['other'] // required pools need not offer the service directly
  const alternatives = [
    { id: 'a', resources: [pool.id, a.id] }, { id: 'b', resources: [b.id] },
    { id: 'c', resources: [inactive.id] }, { id: 'd', resources: [wrongService.id] },
  ]
  for (const [from, to, midnight, hours] of [
    ['2027-03-28', '2027-03-30', '2027-03-27T23:00Z', 5],
    ['2027-10-31', '2027-11-02', '2027-10-30T22:00Z', 7],
  ] as const) {
    for (const resource of seed.resources) {
      resource.schedules = [{ scheduleType: 'manual', manualSlots: [{
        date: from, startTime: resource === pool ? '00:10' : '00:00', endTime: '06:00',
      }] }]
    }
    const at = (minute: number) => Date.parse(midnight) + minute * 60000
    const iso = (minute: number) => new Date(at(minute)).toISOString()
    const { availability } = createReservationEngine({
      storage: memoryStorage(seed), timezone: 'Europe/Warsaw', actor: 'owner',
      clock: () => at(10), settings: { pendingUntil: 'start', slotStepMinutes: 20 }, allowDurationOverride: true,
      providers: [{ code: 'room', version: 'v1', asOf: at(10), maxAgeMs: 1000,
        intervals: [{ resource: pool.id, blockedStart: at(89), blockedEnd: at(119) }] }],
      policies: {
        booking: [{ code: 'staff', allows: ({ allocations }) =>
          allocations.length === 2 && (allocations[0].resource !== a.id || allocations[0].startTime !== iso(30)) }],
      },
    })
    const common = { serviceId: 'visit', guestCount: 2, durationMinutes: 45 }
    const input = { ...common, alternatives, range: { from, to } }
    const expected = []
    for (let minute = 10; minute < hours * 60; minute += 20) {
      const startTime = iso(minute)
      for (const { id, resources } of alternatives) {
        const check = await availability.check({ ...common, resourceIds: resources, startTime })
        if (check.available) expected.push({
          date: from, alternativeId: id, resources, startTime, endTime: check.endTime,
          plan: { steps: [{ id: 'visit', ...common, startTime, endTime: check.endTime, resourceIds: resources }] },
        })
      }
    }
    assert.equal(expected[0].alternativeId, 'b')
    assert.equal(expected[0].startTime, iso(30))
    assert.equal(expected[1].startTime, iso(130))
    assert.deepEqual(await availability.search(input), expected)
    assert.deepEqual(await availability.search({ ...input, guestCount: 3 }), [])
    assert.deepEqual(await availability.search({ ...input, projection: 'first' }), expected.slice(0, 1))
    assert.deepEqual(await availability.search({ ...input, projection: 'resources' }), expected.slice(0, 2))
    assert.deepEqual(await availability.search({ ...input, projection: 'days' }), [{ date: from }])
    const starts = new Set(expected.slice(1).map(s => s.startTime))
    assert.deepEqual(await availability.search({ ...input, notBefore: iso(31), projection: 'summary' }), [
      { date: from, slotCount: starts.size, firstAvailableAt: iso(130) },
      { date: new Date(Date.parse(from) + 86400000).toISOString().slice(0, 10), slotCount: 0, firstAvailableAt: null },
    ])
  }
})

test('fixed searches never reuse booked capacity or policy decisions from another query', async () => {
  const storage = memoryStorage(catalog())
  const options = { storage, actor: 'owner', clock }
  const api = createReservationEngine(options)
  const [first] = await api.availability.search(query)
  const booked = await api.bookings.create({ key: 'a', plan: visits([
    { service: 'visit', resource: 'staff0', startTime: first.startTime },
  ]) })
  const summary = { ...query, projection: 'summary' } as const
  assert.equal((await api.availability.search(summary))[0].firstAvailableAt, first.endTime)
  assert.equal((await api.availability.search({ ...summary, excludeReservationId: booked.id }))[0].firstAvailableAt,
    first.startTime)
  const veto = createReservationEngine({ ...options, policies: { booking: [{ code: 'no', allows: () => false }] } })
  assert.equal((await veto.availability.search(summary))[0].slotCount, 0)
  assert.equal((await api.availability.search(summary))[0].slotCount, 25)
})

test('cutoffs keep the original grid, empty summary days and alternative priority', async () => {
  const { availability } = createReservationEngine({
    storage: memoryStorage(catalog(3)),
    actor: 'user',
    clock,
    policies: {
      booking: [
        {
          code: 'later',
          allows: ({ steps }) =>
            steps[0].resourceIds[0] !== 'staff0' || steps[0].startTime.slice(11, 16) !== '09:15',
        },
      ],
    },
  })
  const input = {
    ...query,
    resources: { anyOf: ['staff0', 'staff2', 'staff1'] },
    range: { from: query.range.from, to: '2032-01-07' },
    notBefore: '2032-01-06T09:00:00.001Z',
  }
  const all = await availability.search(input)
  assert.deepEqual(all[0].resources, ['staff2'])
  assert.deepEqual(await availability.search({ ...input, projection: 'first' }), all.slice(0, 1))
  assert.deepEqual(await availability.search({ ...input, projection: 'summary' }), [
    { date: '2032-01-05', slotCount: 0, firstAvailableAt: null },
    { date: '2032-01-06', slotCount: 28, firstAvailableAt: '2032-01-06T09:15:00.000Z' },
  ])
})

test('search, planning and exact decisions agree across DST and held capacity', async () => {
  for (const timezone of ['UTC', 'Europe/Warsaw', 'America/New_York']) {
    for (const from of ['2032-03-14', '2032-03-28', '2032-10-31', '2032-11-07']) {
      const range = { from, to: new Date(Date.parse(from) + 86400000).toISOString().slice(0, 10) }
      for (const durationType of ['fixed', 'flexible', 'full-day'] as const) {
        for (const buffer of [0, 15]) {
          const seed = catalog()
          Object.assign(seed.services[0], {
            durationType, bufferTimeBefore: buffer, bufferTimeAfter: buffer,
          })
          for (const staff of seed.resources.slice(0, 2)) {
            staff.schedules = [{ scheduleType: 'manual', manualSlots: [
              { date: from, startTime: '00:00', endTime: '06:00' },
            ] }]
          }
          const { availability, holds } = createReservationEngine({
            storage: memoryStorage(seed), clock, actor: 'owner', timezone,
            settings: { slotStepMinutes: 30 },
          })
          const input = { ...query, range }
          const steps = [{ id: 'visit', serviceId: query.serviceId, resources: query.resources }]
          for (const held of [false, true]) {
            const label = [timezone, from, durationType, buffer, held].join(' ')
            const slots = await availability.search(input)
            const plans = await availability.findPlans({ range, steps, limit: 100 })
            assert.deepEqual(plans.map(p => p.plan), slots.map(p => p.plan), label)
            assert.deepEqual(slots.map(s => s.endTime), plans.map(p => p.endTime), label)
            const starts = await availability.findPlans({ range, steps, limit: 100, projection: 'starts' })
            assert.deepEqual(starts.map(p => p.startTime), [...new Set(slots.map(s => s.startTime))], label)
            assert.deepEqual(await availability.search({ ...input, projection: 'first' }), slots.slice(0, 1), label)
            assert.deepEqual(await availability.search({ ...input, projection: 'summary' }), [
              { date: from, slotCount: starts.length, firstAvailableAt: slots[0]?.startTime ?? null },
            ], label)
            for (const { plan } of plans) {
              assert.deepEqual(await availability.evaluate({ plan }), { available: true }, label)
            }
            if (!held) await holds.create({ plan: slots[0].plan, key: 'hold' })
          }
        }
      }
    }
  }
})

test('ineligible teams cost no candidates and preserve empty summary days', async () => {
  const seed = catalog(3)
  seed.resources[0].active = false
  seed.resources[1].serviceAccess = 'none'
  seed.resources[2].capacityMode = 'per-guest'
  const counts: number[] = []
  const { availability } = createReservationEngine({
    storage: memoryStorage(seed), actor: 'owner', clock, timezone: 'UTC',
    observe(event) {
      if (event.kind === 'operation' && event.query?.kind === 'search') counts.push(event.query.candidates)
    },
  })
  const input = { ...query, resources: { anyOf: ['staff0', 'staff1', 'staff2'] }, guestCount: 2 }
  for (const projection of ['slots', 'first', 'resources', 'days'] as const) {
    assert.deepEqual(await availability.search({ ...input, projection }), [])
  }
  assert.deepEqual(await availability.search({ ...input, projection: 'summary' }), [
    { date: query.range.from, slotCount: 0, firstAvailableAt: null },
  ])
  assert.deepEqual(counts, [0, 0, 0, 0, 0])
})

test('both grids use snapshot time, respect the exact start boundary and preserve past summaries', async () => {
  for (const pendingUntil of ['start', 'end'] as const) {
    const counts: number[] = []
    const { availability } = createReservationEngine({
      storage: memoryStorage(catalog()), actor: 'owner', timezone: 'UTC',
      clock: () => Date.parse('2032-01-06T09:15:00Z'), settings: { pendingUntil },
      observe(event) {
        if (event.kind === 'operation' && event.query) counts.push(event.query.candidates)
      },
    })
    const steps = [{ id: 'visit', serviceId: query.serviceId, resources: query.resources }]
    assert.deepEqual(await availability.search({ ...query, projection: 'summary' }), [
      { date: query.range.from, slotCount: 0, firstAvailableAt: null },
    ])
    assert.deepEqual(await availability.findPlans({ range: query.range, steps }), [])
    assert.deepEqual(counts, [0, 0])
    const range = { from: query.range.from, to: '2032-01-07' }
    const [slot] = await availability.search({ ...query, range, projection: 'first' })
    assert.equal(slot.startTime, pendingUntil === 'start' ? '2032-01-06T09:30:00.000Z' : '2032-01-06T09:15:00.000Z')
    const [offer] = await availability.findPlans({ range, steps, limit: 1 })
    assert.deepEqual(offer.plan, slot.plan)
  }
})

test('minimum plan span uses the authorized override rather than the catalog default', async () => {
  const seed = catalog()
  seed.services[0].durationOverride = { min: 30, max: 90 }
  const { availability } = createReservationEngine({
    storage: memoryStorage(seed), clock, actor: 'owner', allowDurationOverride: true,
  })
  const [offer] = await availability.findPlans({
    range: query.range, constraints: { maxTotalDurationMinutes: 30 },
    steps: [{ id: 'visit', serviceId: 'visit', resources: query.resources, durationMinutes: 30 }],
  })
  assert.equal(offer.endTime, '2032-01-05T09:30:00.000Z')
})

test('series snapshots keep boolean fixed checks and the optional shared denial set', async () => {
  const store = memoryStorage(catalog())
  const options = prepareSeriesRequest({ scope: 'clinic', actor: 'owner', clock }).options()
  const step = {
    guestCount: 1, id: 'visit', serviceId: 'visit', resourceIds: ['staff0'], startTime: '2032-01-05T09:00:00.000Z',
  }
  const plan = await prepare(store, { steps: [step] }, options)
  const { from, to, lines } = plan
  store.busy = async () => [{ resource: 'pool', units: 1, blockedStart: from, blockedEnd: to }]
  const resources = await store.resources(['staff0', 'pool'])
  const checks = await snapshot(store, resources, from, to, options)
  const hours = checks.day('staff0', '2032-01-05')
  assert.deepEqual(hours.windows, [{ start: new Date(from), end: new Date('2032-01-05T17:00Z') }])
  hours.windows[0].start.setTime(0)
  assert.equal(checks.day('staff0', '2032-01-05').windows[0].start.getTime(), from)
  const denied = new Set<number>()
  const accepts = checks.prepareFixed(lines, plan.catalog.get('visit')!, step, denied)
  assert.equal(accepts({ start: new Date(from), end: new Date(to) }), false)
  assert.equal(accepts({ start: new Date(to), end: new Date(to + (to - from)) }), true)
  assert.deepEqual([...denied], [from])
})

test('dense summaries agree with distinct offers on shifted grids, word edges and repeated hours', async () => {
  for (const [timezone, date, to] of [
    ['UTC', '2032-10-31', '2032-11-01'],
    ['Europe/Warsaw', '2032-10-31', '2032-11-01'],
    ['Europe/Warsaw', '2032-03-28', '2032-03-29'],
    ['Australia/Lord_Howe', '2032-04-04', '2032-04-05'],
  ]) {
    for (const slotStepMinutes of [1, 5, 6, 10, 15, 20, 30, 31]) {
      const seed = catalog()
      let candidates = -1
      for (const [i, staff] of seed.resources.slice(0, 2).entries()) {
        staff.schedules = [{ scheduleType: 'manual', manualSlots: [
          { date, startTime: i ? '00:01' : '00:00', endTime: '06:00' },
          { date, startTime: '22:11', endTime: '23:59' },
        ] }]
      }
      const store = memoryStorage(seed)
      const blockedStart = Date.parse(date + 'T00:31Z')
      store.busy = async () => [
        { resource: 'pool', units: 1, blockedStart, blockedEnd: blockedStart + 60000 },
        { resource: 'staff0', units: 1, blockedStart, blockedEnd: blockedStart + 3600000 },
      ]
      const { availability } = createReservationEngine({
        storage: store, actor: 'customer', timezone, clock, settings: { slotStepMinutes },
        observe(event) {
          if (event.kind === 'operation' && event.query) candidates = event.query.candidates
        },
      })
      const input = { ...query, range: { from: date, to } }
      const starts = new Set((await availability.search(input)).map(offer => offer.startTime))
      assert.ok(starts.size > (slotStepMinutes <= 6 ? 32 : 0))
      assert.deepEqual(await availability.search({ ...input, projection: 'summary' }), [
        { date, slotCount: starts.size, firstAvailableAt: [...starts].sort()[0] },
      ])
      assert.equal(candidates === 0, slotStepMinutes <= 30)
    }
  }
})

test('a rollback crossing midnight excludes starts on the previous local date', async () => {
  const seed = catalog(1)
  const date = '2009-11-01'
  seed.resources[0].schedules = [{ scheduleType: 'manual', manualSlots: [
    { date, startTime: '00:00', endTime: '03:00' },
  ] }]
  const { availability } = createReservationEngine({
    storage: memoryStorage(seed), actor: 'customer', timezone: 'America/St_Johns',
    clock: () => Date.parse('2009-10-01'), settings: { slotStepMinutes: 1 },
  })
  const input = {
    serviceId: 'visit', resources: { anyOf: ['staff0'] }, range: { from: date, to: '2009-11-02' },
  }
  const offers = await availability.search(input)
  // 00:01 jumps back to 23:01. Only the first midnight and 00:00–02:00 survive.
  assert.equal(offers.length, 122)
  assert.deepEqual(await availability.search({ ...input, projection: 'summary' }), [
    { date, slotCount: offers.length, firstAvailableAt: offers[0].startTime },
  ])
})

test('summary retries only unresolved starts and resets the grid when hours change', async () => {
  const seed = catalog(4)
  const date = query.range.from
  seed.resources[3].schedules = [{ scheduleType: 'manual', manualSlots: [
    { date, startTime: '08:00', endTime: '10:00' },
  ] }]
  const store = memoryStorage(seed)
  const blockedStart = Date.parse(date + 'T09:00Z')
  store.busy = async () => ['staff0', 'staff1'].map((resource, i) => ({
    resource, units: 1, blockedStart, blockedEnd: blockedStart + (2 - i) * 3600000,
  }))
  const counts: number[] = []
  const { availability } = createReservationEngine({
    storage: store, actor: 'customer', timezone: 'UTC', clock, settings: { slotStepMinutes: 60 },
    observe(event) {
      if (event.kind === 'operation' && event.query) counts.push(event.query.candidates)
    },
  })
  const resources = { anyOf: ['staff0', 'staff1', 'staff2', 'staff3'] }
  assert.deepEqual(await availability.search({ ...query, resources, projection: 'summary' }), [
    { date, slotCount: 9, firstAvailableAt: date + 'T08:00:00.000Z' },
  ])
  // Switch windows while 09:00 is still unresolved, then return to the original grid.
  const reordered = { anyOf: ['staff0', 'staff1', 'staff3', 'staff2'] }
  assert.deepEqual(await availability.search({ ...query, resources: reordered, projection: 'summary' }), [
    { date, slotCount: 9, firstAvailableAt: date + 'T08:00:00.000Z' },
  ])
  assert.deepEqual(counts, [8 + 2 + 1 + 2, 8 + 2 + 2 + 8])
})

test('dense common shifts match offers across capacity changes, buffers and partial grid words', async () => {
  const seed = catalog()
  Object.assign(seed.services[0], {
    durationOverride: { min: 10, max: 60 }, bufferTimeBefore: 3, bufferTimeAfter: 7,
  })
  Object.assign(seed.resources[2], { capacityMode: 'per-guest', quantity: 3 })
  const store = memoryStorage(seed)
  const base = Date.parse(query.range.from + 'T09:00Z')
  const at = (minute: number) => base + minute * 60_000
  const block = (resource: string, start: number, end: number) =>
    ({ resource, blockedStart: at(start), blockedEnd: at(end), units: 1 })
  store.busy = async () => [
    block('pool', -60, 480), block('pool', 60, 90), block('pool', 90, 110),
    block('staff0', 0, 29), block('staff1', 0, 40),
    block('staff0', 150, 260), block('staff1', 200, 320),
    { ...block('pool', 450, 470), blockedEnd: at(470) + 1 },
  ]
  for (const slotStepMinutes of [1, 2, 3, 4, 5, 10, 15, 20, 30]) {
    const { availability } = createReservationEngine({
      storage: store, actor: 'customer', timezone: 'UTC', clock, allowDurationOverride: true,
      settings: { slotStepMinutes },
    })
    for (const cutoff of [at(0) + 1, at(32), at(440), at(470), at(470) + 1]) {
      const input = { ...query, guestCount: 2, durationMinutes: 10, notBefore: new Date(cutoff).toISOString() }
      const starts = new Set((await availability.search(input)).map(offer => offer.startTime))
      if (cutoff === at(32) && slotStepMinutes === 1) assert.ok(starts.has(new Date(at(32)).toISOString()))
      assert.deepEqual(await availability.search({ ...input, projection: 'summary' }), [{
        date: query.range.from, slotCount: starts.size, firstAvailableAt: starts.values().next().value ?? null,
      }])
    }
  }
})

test('dense summaries still invoke time-dependent policies for each start', async () => {
  const { availability } = createReservationEngine({
    storage: memoryStorage(catalog()), actor: 'customer', timezone: 'UTC', clock,
    settings: { slotStepMinutes: 1 },
    policies: { booking: [{
      code: 'noon', allows: ({ steps }) => steps[0].startTime.slice(11, 16) === '12:00',
    }] },
  })
  assert.deepEqual(await availability.search({ ...query, projection: 'summary' }), [
    { date: query.range.from, slotCount: 1, firstAvailableAt: query.range.from + 'T12:00:00.000Z' },
  ])
})

test('busy single-shift summaries switch at four remaining starts after the cutoff', async () => {
  const store = memoryStorage(catalog(1))
  const date = query.range.from
  const at = (time: string) => date + 'T' + time + ':00.000Z'
  store.busy = async () => [{
    resource: 'staff0', units: 1, blockedStart: Date.parse(at('15:00')), blockedEnd: Date.parse(at('15:30')),
  }]
  const counts: number[] = []
  const { availability } = createReservationEngine({
    storage: store, actor: 'customer', timezone: 'UTC', clock, settings: { slotStepMinutes: 30 },
    observe(event) {
      if (event.kind === 'operation' && event.query) counts.push(event.query.candidates)
    },
  })
  for (const time of ['14:30', '15:00']) {
    assert.deepEqual(await availability.search({
      ...query, resources: { anyOf: ['staff0'] }, projection: 'summary', notBefore: at(time),
    }), [{ date, slotCount: 2, firstAvailableAt: at('15:30') }])
  }
  store.busy = async () => []
  assert.deepEqual(await availability.search({
    ...query, resources: { anyOf: ['staff0'] }, projection: 'summary', notBefore: at('15:00'),
  }), [{ date, slotCount: 3, firstAvailableAt: at('15:00') }])
  assert.deepEqual(counts, [0, 3, 0])
})

test('first, days and resources skip blocked shifts and recheck earlier pools after a jump', async () => {
  const seed = catalog()
  Object.assign(seed.services[0], { bufferTimeBefore: 5, bufferTimeAfter: 10 })
  const store = memoryStorage(seed)
  const date = '2032-01-06'
  const at = (time: string) => Date.parse(date + 'T' + time + 'Z')
  store.busy = async () => [
    { resource: 'pool', units: 1, blockedStart: at('00:00') - 86400000, blockedEnd: at('00:00') },
    ...['staff0', 'staff1'].map(resource => ({
      resource, units: 1, blockedStart: at('09:00'), blockedEnd: at('10:10') + 1,
    })),
    { resource: 'pool', units: 1, blockedStart: at('10:30'), blockedEnd: at('12:10') },
    { resource: 'staff1', units: 1, blockedStart: at('13:25'), blockedEnd: at('17:00') },
  ]
  const counts: number[] = []
  const { availability } = createReservationEngine({
    storage: store, actor: 'customer', timezone: 'UTC', clock, settings: { slotStepMinutes: 15 },
    observe(event) {
      if (event.kind === 'operation' && event.query) counts.push(event.query.evaluations)
    },
  })
  const input = {
    ...query, resources: { anyOf: ['staff1', 'staff0'] },
    range: { from: query.range.from, to: '2032-01-07' },
  }
  const slots = await availability.search(input)
  assert.equal(slots[0].startTime, new Date(at('12:15')).toISOString())
  assert.deepEqual(slots[0].resources, ['staff1'])
  assert.deepEqual(await availability.search({ ...input, projection: 'first' }), slots.slice(0, 1))
  assert.deepEqual(await availability.search({ ...input, projection: 'days' }), [{ date }])
  assert.deepEqual(await availability.search({ ...input, projection: 'resources' }), slots.slice(0, 2))
  assert.deepEqual(counts.slice(1), [1, 1, 2])
})

test('occupancy covers the previous date when the clock rolls back through midnight', async () => {
  const date = '2009-10-31'
  const seed = catalog(1)
  seed.services[0].duration = 10
  seed.resources[0].schedules = [{ scheduleType: 'manual', manualSlots: [
    { date, startTime: '22:00', endTime: '23:59' },
  ] }]
  const { availability, holds } = createReservationEngine({
    storage: memoryStorage(seed), actor: 'customer', timezone: 'America/St_Johns',
    clock: () => Date.parse('2009-10-01'), settings: { slotStepMinutes: 10 },
  })
  const input = {
    serviceId: 'visit', resources: { anyOf: ['staff0'] }, range: { from: date, to: '2009-11-01' },
    notBefore: '2009-11-01T03:00:00.000Z',
  }
  const [held, free] = await availability.search(input)
  assert.equal(held.startTime, input.notBefore)
  assert.equal(free.startTime, '2009-11-01T03:10:00.000Z')
  await holds.create({ plan: held.plan, key: 'repeated-evening' })
  assert.deepEqual(await availability.evaluate({ plan: held.plan }), { available: false, reason: 'slot_taken' })
  for (const projection of ['slots', 'first', 'resources'] as const) {
    assert.deepEqual(await availability.search({ ...input, projection }), [free])
  }
  assert.deepEqual(await availability.search({ ...input, projection: 'summary' }), [
    { date, slotCount: 1, firstAvailableAt: free.startTime },
  ])
  const plans = await availability.findPlans({
    range: input.range, notBefore: input.notBefore,
    steps: [{ id: 'visit', serviceId: input.serviceId, resources: input.resources }],
  })
  assert.deepEqual(plans.map(o => o.startTime), [free.startTime])
})

test('repeating midnight within the same date does not require extra calendar coverage', async () => {
  const clock = () => Date.parse('2009-10-01')
  const { availability } = createReservationEngine({
    storage: memoryStorage(catalog()), actor: 'customer', timezone: 'Atlantic/Azores', clock,
    providers: [{
      code: 'room', version: 'v1', asOf: clock(), maxAgeMs: 1000, intervals: [],
      coverage: { from: Date.parse('2009-10-24T00:00Z'), to: Date.parse('2009-10-25T00:00Z') },
    }],
  })
  const range = { from: '2009-10-24', to: '2009-10-25' }
  assert.equal((await availability.search({ ...query, range, projection: 'first' })).length, 1)
})

test('capacity seeks only scan the current probe and jump to the real end of a block', async () => {
  const seed = catalog(1)
  seed.resources[1].quantity = 2
  const store = memoryStorage(seed)
  const start = Date.parse(query.range.from + 'T09:00Z')
  const minute = 60_000
  const rows = Array.from({ length: 480 }, (_, i) => ({
    resource: 'pool', units: 1, blockedStart: start + i * minute, blockedEnd: start + (i + 0.5) * minute,
  }))
  store.busy = async () => [...rows, {
    resource: 'staff0', units: 1, blockedStart: start, blockedEnd: start + 300 * minute + 1,
  }]
  const scans: number[] = []
  const { availability } = createReservationEngine({
    storage: store, actor: 'customer', timezone: 'UTC', clock, settings: { slotStepMinutes: 1 },
    observe(event) {
      if (event.kind === 'operation' && event.query) scans.push(event.query.intervalScans ?? 0)
    },
  })
  const input = { ...query, resources: { anyOf: ['staff0'] } }
  const [first] = await availability.search({ ...input, projection: 'first' })
  assert.equal(first.startTime, new Date(start + 301 * minute).toISOString())
  assert.deepEqual(await availability.search({ ...input, projection: 'summary' }), [
    { date: query.range.from, slotCount: 120, firstAvailableAt: first.startTime },
  ])
  assert.ok(scans[0] > 0 && scans[0] < 250)
  assert.ok(scans[1] >= 960)
})
