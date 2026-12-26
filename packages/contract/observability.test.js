import test from 'node:test'
import assert from 'node:assert/strict'
import { createReserve, ReservationError } from '@akariworks/reserve'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
import { createReserveMetrics, createTransactionMetrics } from '@akariworks/reserve/worker'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage, visits } from './fixtures.ts'

const plan = visits([stage])
const booking = { plan, key: 'secret-key' }
const scope = 'private-clinic'
const context = { scope, principal: 'private-customer' }
const check = {
  serviceId: stage.service,
  resourceIds: [stage.resource],
  startTime: stage.startTime,
}

function setup(options = {}) {
  const events = []
  const store = memoryStorage(catalog())
  const reserve = createReserve({
    storage: () => store,
    clock,
    observe: (event) => events.push(event),
    ...options,
  })
  return { reserve, store, events, api: reserve.forRequest(context) }
}

test('one observation per operation, including concurrent replays and exact negative decisions', async () => {
  const { api, events, store } = setup()
  const [a, b] = await Promise.all([api.bookings.create(booking), api.bookings.create(booking)])
  assert.deepEqual(a, b)
  assert.equal(store.inspect().events.length, 1)
  assert.deepEqual(events.map((e) => e.outcome).sort(), ['replay', 'success'])
  await api.availability.evaluate({ plan })
  await api.availability.check(check)
  await assert.rejects(api.holds.create({ ...booking, key: 'hold' }), { code: 'slot_taken' })
  await assert.rejects(api.bookings.cancel({ id: a.id, key: 'cancel', revision: 2 }), {
    code: 'stale_revision',
  })
  await assert.rejects(api.bookings.create({ ...booking, principal: 'fake' }), {
    code: 'unknown_field',
  })
  await api.availability.search(query)
  assert.deepEqual(
    events.slice(2).map((e) => [e.operation, e.outcome, e.reason]),
    [
      ['availability.evaluate', 'conflict', 'slot_taken'],
      ['availability.check', 'conflict', 'slot_taken'],
      ['holds.create', 'conflict', 'slot_taken'],
      ['bookings.cancel', 'conflict', 'stale_revision'],
      ['bookings.create', 'invalid', 'invalid_input'],
      ['availability.search', 'success', undefined],
    ],
  )
  for (const event of events) {
    assert(Object.isFrozen(event))
    assert.equal(event.kind, 'operation')
    assert.equal(event.joined, false)
    assert(Number.isFinite(event.durationMs) && event.durationMs >= 0)
    assert.deepEqual(
      Object.keys(event)
        .filter((k) => k !== 'reason')
        .sort(),
      [
        'durationMs',
        'joined',
        'kind',
        'operation',
        'outcome',
        ...(event.operation === 'availability.search' ? ['query'] : []),
      ],
    )
  }
  assert.doesNotMatch(JSON.stringify(events), /private-|secret-|staff0|2032-/)
})

test('host policy diagnostics distinguish rejection from failure without leaking the public input', async () => {
  const { api, events } = setup({ policies: { booking: [{ code: 'clinic_hours', allows: () => false }] } })
  const denied = { available: false, reason: 'policy_denied' }
  assert.deepEqual(await api.availability.evaluate({ plan }), denied)
  assert.deepEqual(await api.availability.check(check), denied)
  await assert.rejects(api.bookings.create(booking), { code: 'policy_denied' })
  for (const event of events) {
    assert.deepEqual(
      [event.policy, event.reason, event.outcome],
      ['clinic_hours', 'policy_denied', 'denied'],
    )
  }
  assert.equal(events.length, 3)
  const broken = setup({
    policies: {
      booking: [
        {
          code: 'failing_policy',
          allows() {
            throw Error('private-detail')
          },
        },
      ],
    },
  })
  await assert.rejects(broken.api.bookings.create(booking), /Booking policy failed/)
  const [event] = broken.events
  assert.deepEqual(
    [event.outcome, event.reason, event.policy],
    ['error', 'policy_failure', 'failing_policy'],
  )
  assert.doesNotMatch(JSON.stringify(event), /private-/)
  assert.equal(broken.store.inspect().events.length, 0)
})

test('an exporter cannot change the clock, a committed result, or the original storage error', async () => {
  let calls = 0
  let next = 0
  const store = memoryStorage(catalog())
  const api = createReservationEngine({
    storage: store,
    actor: 'owner',
    clock: () => {
      calls++
      return clock()
    },
    observe() {
      if (++next === 1) throw Error('broken observer')
      return Promise.reject(Error('offline exporter'))
    },
  })
  const created = await api.bookings.create(booking)
  assert.equal(calls, 2)
  assert.deepEqual(await api.bookings.create(booking), created)
  assert.equal(calls, 2)
  await assert.rejects(api.bookings.create({ ...booking, key: 'other' }), { code: 'slot_taken' })
  assert.equal(next, 3)
  assert.equal(store.inspect().events.length, 1)
  const secret = new ReservationError('private-database-message', 503)
  const failed = setup({
    storage: () =>
      memoryStorage({
        ...catalog(),
        beforeEnqueue: () => {
          throw secret
        },
      }),
  })
  await assert.rejects(failed.api.bookings.create(booking), (error) => error === secret)
  assert.equal(failed.events[0].reason, 'unavailable')
  assert.doesNotMatch(JSON.stringify(failed.events), /private-/)
})

test('observer thenables cannot delay delivery or change an acknowledgment', async () => {
  const sink = Promise.withResolvers()
  let observed = 0
  const { api, reserve } = setup({
    observe(event) {
      if (event.kind === 'operation') return undefined
      observed++
      return { then: (resolve, reject) => sink.promise.then(resolve, reject) }
    },
    outbox: ['mail'],
    plugins: [{ name: 'probe', consumers: [{ name: 'mail', deliver() {} }] }],
  })
  await api.bookings.create(booking)
  assert.equal((await reserve.outbox.drainOutbox({ scope })).delivered, 1)
  assert.equal(observed, 1)
  sink.reject(Error('late exporter failure'))
  assert.equal((await reserve.outbox.inspectOutbox({ scope, consumer: 'mail' })).pending, 0)
  assert.equal((await reserve.outbox.drainOutbox({ scope })).delivered, 0)
})

test('OpenTelemetry instruments use bounded labels and count conflicts separately from failed deliveries', async () => {
  const points = []
  const capture = (name) => (value, labels) => points.push({ name, value, labels })
  const observe = createReserveMetrics({
    createCounter: (name) => ({ add: capture(name) }),
    createHistogram(name, { unit }) {
      assert.equal(unit, /query|planner/.test(name) ? '1' : 'ms')
      return { record: capture(name) }
    },
  })
  let offline = true
  const { api, reserve, store } = setup({
    observe,
    delivery: { retryMs: 0 },
    outbox: ['private-receiver'],
    plugins: [
      {
        name: 'push',
        consumers: [
          {
            name: 'private-receiver',
            deliver() {
              if (offline) throw Error('private-error')
            },
          },
        ],
      },
    ],
  })
  await api.bookings.create(booking)
  await assert.rejects(api.bookings.create({ ...booking, key: 'next' }), { code: 'slot_taken' })
  assert.equal((await reserve.outbox.drainOutbox({ scope })).failures.length, 1)
  offline = false
  await reserve.outbox.drainOutbox({ scope })
  await reserve.outbox.dispatch({ scope, event: store.inspect().events[0] })
  const labels = (name) => points.filter((p) => p.name === name).map((p) => p.labels)
  assert.deepEqual(labels('reserve.operations'), [
    { operation: 'bookings.create', outcome: 'success', joined: 'false' },
    { operation: 'bookings.create', outcome: 'conflict', joined: 'false' },
  ])
  assert.deepEqual(labels('reserve.conflicts'), [
    { operation: 'bookings.create', reason: 'slot_taken' },
  ])
  assert.deepEqual(labels('reserve.outbox.attempts'), [
    { outcome: 'failed' },
    { outcome: 'delivered' },
    { outcome: 'skipped' },
  ])
  assert.deepEqual(labels('reserve.duration'), labels('reserve.operations'))
  assert.deepEqual(labels('reserve.outbox.duration'), labels('reserve.outbox.attempts'))
  await api.availability.search({ ...query, projection: 'first' })
  await api.availability.findPlans({
    range: query.range,
    steps: [{ id: 'one', serviceId: 'visit', resources: query.resources }],
    limit: 1,
  })
  for (const name of ['reserve.query.candidates', 'reserve.query.evaluations', 'reserve.query.interval_scans']) {
    assert.deepEqual(labels(name), [
      { operation: 'availability.search', stop: 'limit' },
      { operation: 'availability.findPlans', stop: 'limit' },
    ])
  }
  assert.deepEqual(labels('reserve.planner.max_index_rows'), labels('reserve.planner.units'))
  assert.deepEqual(labels('reserve.planner.units'), [
    { operation: 'availability.findPlans', stop: 'limit' },
  ])
  assert.doesNotMatch(JSON.stringify(points), /private-|secret-/)
})

test('health reads isolate consumers and scopes, include expired leases and never send a job', async () => {
  let now = clock()
  const start = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const other = memoryStorage(catalog())
  const store = memoryStorage(catalog())
  const { api, reserve, events } = setup({
    storage: (key) => (key === scope ? store : other),
    clock: () => now,
    outbox: ['crm'],
    delivery: { leaseMs: 100 },
    plugins: [
      {
        name: 'push',
        consumers: [
          {
            name: 'crm',
            async deliver() {
              start.resolve()
              await finish.promise
            },
          },
        ],
      },
    ],
  })
  const { id } = await api.bookings.create(booking)
  await api.bookings.confirm({ id, revision: 1, key: 'confirm' })
  const read = (tenant = scope, consumer = 'crm') =>
    reserve.outbox.inspectOutbox({ scope: tenant, consumer })
  const idle = {
    dead: 0,
    oldestFailureMs: 0,
    pending: 0,
    blocked: 0,
    due: 0,
    leased: 0,
    retrying: 0,
    oldestDueMs: 0,
  }
  assert.deepEqual(await read('other'), idle)
  assert.deepEqual(await read(scope, 'mail'), idle)
  await assert.rejects(read(scope, ''), { code: 'invalid_input' })
  const bound = createReserve({ storage: () => ({ ...store, joined: true }) })
  await assert.rejects(bound.outbox.inspectOutbox({ scope, consumer: 'crm' }), {
    code: 'independent_storage_required',
  })
  const draining = reserve.outbox.drainOutbox({ scope })
  draining.then((r) => start.reject(r.failures[0]?.error), start.reject)
  try {
    await start.promise
    assert.deepEqual(await read(), { ...idle, pending: 2, blocked: 1, leased: 1 })
    now += 112
    assert.deepEqual(await read(), { ...idle, pending: 2, blocked: 1, due: 1, oldestDueMs: 12 })
  } finally {
    finish.resolve()
  }
  assert.equal((await draining).delivered, 1)
  assert.deepEqual(await read(), { ...idle, pending: 1, due: 1 })
  assert.deepEqual(
    events.map((e) => e.kind),
    ['operation', 'operation', 'delivery'],
  )
})

test('range diagnostics isolate concurrent calls and never enter offers', async () => {
  const { api, events } = setup()
  const [offers, empty] = await Promise.all([
    api.availability.search({ ...query, projection: 'first' }),
    api.availability.search({ ...query, notBefore: '2032-01-06T00:00:00Z' }),
  ])
  assert.equal(offers.length, 1)
  assert.equal('query' in offers[0], false)
  assert.deepEqual(empty, [])
  assert.equal(events.length, 2)
  assert.deepEqual(events.find((e) => e.query.stop === 'limit').query, {
    kind: 'search',
    candidates: 1,
    evaluations: 1,
    stop: 'limit',
  })
  assert.deepEqual(events.find((e) => e.query.stop === 'complete').query, {
    kind: 'search',
    candidates: 0,
    evaluations: 0,
    stop: 'complete',
  })
  assert(events.every((e) => Object.isFrozen(e.query)))
  assert.doesNotMatch(JSON.stringify(events), /private-|secret-|staff0|2032-/)
})

test('planner reports budget exhaustion separately from errors and never returns partial offers', async () => {
  const { api, events } = setup({
    settings: { slotStepMinutes: 1 },
    policies: {
      booking: [
        { code: 'first_only', allows: ({ steps }) => steps[0].startTime === stage.startTime },
      ],
    },
  })
  const steps = [{ id: 'one', serviceId: 'visit', resources: { allOf: ['staff0'] } }]
  await assert.rejects(
    api.availability.findPlans({
      steps,
      limit: 2,
      range: { from: query.range.from, to: '2032-04-01' },
    }),
    { code: 'narrow_range', status: 413 },
  )
  assert.equal(events.length, 1)
  const work = events[0].query
  assert.equal(work.stop, 'budget')
  assert.equal(work.budget, 100000)
  assert(work.units <= work.budget && work.units > 99990)
  assert(work.evaluations > 1)
  const failed = setup({
    policies: {
      booking: [
        {
          code: 'offline',
          allows: () => {
            throw Error('private-detail')
          },
        },
      ],
    },
  })
  await assert.rejects(failed.api.availability.findPlans({ steps, range: query.range }))
  assert.equal(failed.events[0].query.stop, 'error')
  assert.equal(failed.events[0].reason, 'policy_failure')
  assert.doesNotMatch(JSON.stringify(failed.events), /private-detail/)
})

test('opaque writer failures preserve rejection identity and roll back the command', async () => {
  const opaque = new Proxy({}, { getPrototypeOf() { throw Error('private-detail') } })
  for (const reason of [null, undefined, opaque]) {
    const store = memoryStorage({ ...catalog(), beforeEnqueue() { throw reason } })
    const before = store.inspect()
    const { api, events } = setup({ storage: () => store })
    await assert.rejects(api.bookings.create(booking), error => error === reason)
    assert.deepEqual(store.inspect(), before)
    assert.deepEqual(events.map(event => event.reason), ['internal_error'])
  }
})

test('search and planning skip entire days excluded by built-in booking notice', async () => {
  const lower = '2032-01-11T09:00:00.000Z'
  const minimumNoticeMinutes = (Date.parse(lower) - clock()) / 60000
  const seed = catalog(20)
  const store = memoryStorage(seed)
  const resources = { anyOf: seed.resources.slice(0, 20).map(row => row.id) }
  const range = { from: '2032-01-05', to: '2032-01-12' }
  const policy = bookingWindowPolicy({ minimumNoticeMinutes })
  let work
  const availability = booking => createReserve({
    clock, storage: () => store, settings: { slotStepMinutes: 1 }, policies: { booking: [booking] },
    observe(event) { work = event.query },
  }).forRequest(context).availability
  const api = availability(policy)
  const input = { range, serviceId: 'other', resources, projection: 'first' }
  assert.equal((await api.search(input))[0].startTime, lower)
  assert.equal(work.evaluations, 1)
  const steps = [{ id: 'one', serviceId: 'other', resources }]
  assert.equal((await api.findPlans({ range, steps, limit: 1 }))[0].startTime, lower)
  assert.equal(work.evaluations, 1)
  const custom = availability({ ...policy, allows: () => true })
  assert.equal((await custom.search(input))[0].startTime, stage.startTime)
})

test('transaction metrics keep unknown outcomes distinct and skip host callbacks', () => {
  const points = []
  const observe = createTransactionMetrics({
    createCounter: name => ({ add: (value, labels) => points.push([name, value, labels]) }),
  })
  for (const status of ['returned', 'failed', 'unknown', 'not_started', 'commit_returned']) observe({ status })
  assert.deepEqual(points, ['unknown', 'not_started', 'commit_returned'].map(status =>
    ['reserve.transactions', 1, { status }]))
})
