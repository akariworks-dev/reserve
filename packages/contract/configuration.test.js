import test from 'node:test'
import assert from 'node:assert/strict'
import { ConfigurationError, ReservationError, createReserve } from '@akariworks/reserve'
import { createReservationEngine, createReserveFactory } from '@akariworks/reserve/adapter'
import { reservationPlugin } from '@akariworks/reserve-payload'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage, visits } from './fixtures.js'

const { range } = query
const context = { scope: 'alpha', principal: 'customer', offering: 'visit' }
const admin = (reserve, scope = context.scope) =>
  reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog
const offering = () => ({
  id: 'visit',
  version: 2,
  steps: [{ key: 'first', serviceId: 'visit', resources: { anyOf: ['staff1', 'staff0'] } }],
})

test('configuration typos include the failing path before storage is bound', () => {
  const wrong = JSON.parse('{"maxActivePerOwneR":1}')
  let opened = 0
  const storage = () => {
    opened++
    return memoryStorage(catalog())
  }
  const isTypo = (error) =>
    error instanceof ConfigurationError &&
    error instanceof ReservationError &&
    error.code === 'unknown_field' &&
    error.path === 'constraints.maxActivePerOwneR'
  assert.throws(() => createReserve({ storage, constraints: wrong }), isTypo)
  assert.throws(() => reservationPlugin({ authorize: () => context, constraints: wrong }), isTypo)
  assert.throws(() => createReserveFactory({ rulez: wrong }), {
    code: 'unknown_field',
    path: 'rulez',
  })
  assert.throws(() => createReserveFactory({ plugins: [{ name: 'limit', constraints: wrong }] }), {
    code: 'unknown_field',
    path: 'plugins[0].constraints.maxActivePerOwneR',
  })
  assert.equal(opened, 0)
})

test('rules share validation in standalone engines and factories before the first request', () => {
  for (const [field, value, code = 'invalid_input'] of [
    ['slotStepMinutes', 0, 'invalid_slot_step'],
    ['slotStepMinutes', 1441, 'invalid_slot_step'],
    ['holdMs', 0],
    ['pendingMs', 0],
    ['pendingMs', -1],
    ['pendingMs', 0.1],
    ['pendingMs', Number.MAX_SAFE_INTEGER + 1],
    ['pendingMs', null],
    ['pendingMs', '1000'],
    ['maxFlexibleDuration', 1.5],
    ['pendingUntil', 'late'],
    ['rescheduleStatus', null],
    ['maxActivePerOwner', -1, 'invalid_owner_limit'],
    ['cancellationNoticeMinutes', -1, 'invalid_notice'],
    ['rescheduleNoticeMinutes', '20', 'invalid_notice'],
  ]) {
    const group = ['maxActivePerOwner', 'cancellationNoticeMinutes', 'rescheduleNoticeMinutes'].includes(field)
      ? 'constraints' : 'settings'
    const config = { [group]: { [field]: value } }
    const error = { code, path: group + '.' + field }
    assert.throws(() => createReserveFactory(config), error)
    assert.throws(
      () => createReservationEngine({ storage: memoryStorage(catalog()), actor: 'one', ...config }),
      error,
    )
  }
  for (const path of ['settings', 'constraints', 'policies']) {
    for (const invalid of [null, [], new Map(), 'invalid'])
      assert.throws(() => createReserveFactory({ [path]: invalid }), { path })
  }
  assert.throws(() => createReserveFactory({ clock: false }), { path: 'clock' })
  assert.throws(() => createReserveFactory({ delivery: { maxAttempts: 0 } }), {
    code: 'invalid_delivery',
  })
  assert.throws(() => createReserveFactory({ delivery: { maxAttemps: 2 } }), {
    path: 'delivery.maxAttemps',
  })
  const consumer = { name: 'mail', deliver() {} }
  assert.throws(
    () =>
      createReserveFactory({
        plugins: [
          { name: 'a', consumers: [consumer] },
          { name: 'b', consumers: [consumer] },
        ],
      }),
    { code: 'invalid_consumer' },
  )
})

test('compiled rules, delivery handlers and graph stay private across independent bindings', async () => {
  const definition = offering()
  const constraints = { maxActivePerOwner: 1 }
  const sent = []
  const consumer = { name: 'mail', deliver: (_, { scope }) => sent.push(scope) }
  const bind = createReserveFactory({
    clock,
    definitions: [definition],
    constraints,
    plugins: [{ name: 'notify', consumers: [consumer] }],
    outbox: ['mail'],
  })
  constraints.maxActivePerOwner = 5
  definition.steps[0].resources.anyOf.reverse()
  consumer.deliver = () => assert.fail('registration mutated')
  for (const scope of ['alpha', 'beta']) {
    const store = memoryStorage(catalog())
    const reserve = bind(() => store)
    const api = reserve.forRequest({ ...context, scope })
    const find = () => api.availability.findPlans({ range, limit: 1 })
    const [offer] = await find()
    assert.deepEqual(offer.plan.steps[0].resourceIds, ['staff1'])
    offer.plan.steps[0].resourceIds[0] = 'staff0'
    const [fresh] = await find()
    assert.deepEqual(fresh.plan.steps[0].resourceIds, ['staff1'])
    const first = await api.bookings.create({ key: 'a', plan: fresh.plan })
    assert.deepEqual((await store.claim(first.id)).bindings, [{ key: 'first', stepId: 'first' }])
    assert.deepEqual(await find(), [])
    await assert.rejects(
      api.bookings.create({
        key: 'b',
        plan: visits([{ ...stage, startTime: '2032-01-05T11:00Z' }]),
      }),
      { code: 'owner_limit' },
    )
    assert.equal((await reserve.outbox.drainOutbox({ scope })).delivered, 1)
  }
  assert.deepEqual(sent, ['alpha', 'beta'])
})

test('catalog checks use live dependencies and overlay patch rows without writing', async () => {
  const seed = catalog()
  const reads = []
  const a = memoryStorage({ ...seed, onRead: (name) => reads.push(name) })
  const b = memoryStorage({ resources: [], services: [] })
  const retired = {
    ...offering(),
    version: 1,
    steps: [{ key: 'old', serviceId: 'retired', resources: { allOf: ['old'] } }],
  }
  const reserve = createReserve({
    clock,
    storage: (scope) => (scope === 'alpha' ? a : b),
    definitions: [offering(), retired],
    settings: { maxFlexibleDuration: 30 },
  })
  const one = admin(reserve)
  assert.deepEqual(await one.check(), [])
  assert.deepEqual(reads, ['services', 'resources'])
  const two = admin(reserve, 'beta')
  assert.deepEqual(await two.check(), [
    { severity: 'error', code: 'unknown_service', serviceId: 'visit' },
    { severity: 'error', code: 'unknown_resource', resourceId: 'staff0' },
    { severity: 'error', code: 'unknown_resource', resourceId: 'staff1' },
  ])
  assert.deepEqual(await two.check(seed), [])
  assert.equal((await b.services(['visit'])).size, 0)
  const patch = {
    services: [{ ...seed.services[0], requiredResources: ['new-pool'] }],
    resources: [],
  }
  assert.deepEqual(await one.check(patch), [
    { severity: 'error', code: 'unknown_resource', resourceId: 'new-pool' },
  ])
  patch.resources.push({ ...seed.resources.at(-1), id: 'new-pool', services: ['absent'] })
  assert.deepEqual(await one.check(patch), [
    { severity: 'error', code: 'unknown_service', serviceId: 'absent' },
  ])
  patch.resources[0].services = ['visit']
  assert.deepEqual(await one.check(patch), [])
  assert.deepEqual((await a.services(['visit'])).get('visit').requiredResources, ['pool'])
  await assert.rejects(one.check({ resources: [], services: [{ id: 'bad' }] }), {
    code: 'invalid_service',
  })
})

test('incompatible flexible durations fail before catalog writes or occupancy reads', async () => {
  const seed = catalog()
  const reads = []
  const store = memoryStorage({ ...seed, onRead: (name) => reads.push(name) })
  const reserve = createReserve({
    storage: () => store,
    clock,
    definitions: [offering()],
    settings: { maxFlexibleDuration: 30 },
  })
  const service = { ...seed.services[0], durationType: 'flexible' }
  const patch = { services: [service], resources: [] }
  const expected = {
    code: 'flexible_duration_conflict',
    serviceId: 'visit',
    minimum: 60,
    maximum: 30,
  }
  const manager = admin(reserve)
  assert.deepEqual(await manager.check(patch), [{ severity: 'error', ...expected }])
  await assert.rejects(manager.apply(patch), expected)
  assert.equal((await store.services(['visit'])).get('visit').durationType, 'fixed')
  // Simulate an existing incompatible row imported outside the configured admin.
  seed.services[0] = service
  reads.length = 0
  const api = reserve.forRequest(context)
  for (const run of [
    () => api.availability.search(query),
    () => api.availability.findPlans({ range }),
    () => api.bookings.create({ key: 'bad', plan: visits([stage]) }),
  ]) {
    await assert.rejects(run(), { code: expected.code, status: 409 })
  }
  assert.deepEqual(reads, ['services', 'services', 'services'])
  assert.equal(store.inspect().events.length, 0)
  assert.deepEqual(
    await manager.check({ resources: [], services: [{ ...service, active: false }] }),
    [],
  )
  await manager.apply({ resources: [], services: [{ ...service, duration: 30 }] })
  assert.deepEqual(await manager.check(), [])
  assert.equal((await api.availability.findPlans({ range, limit: 1 })).length, 1)
})

test('wide offers warn per version including mandatory pools and still sell narrowed plans', async () => {
  const seed = catalog(132)
  const store = memoryStorage(seed)
  const steps = [0, 66].map((start, i) => ({
    key: 'stage' + i,
    serviceId: 'visit',
    resources: { anyOf: seed.resources.slice(start, start + 66).map((r) => r.id) },
  }))
  const reserve = createReserve({
    clock,
    storage: () => store,
    definitions: [{ ...offering(), steps }],
  })
  const manager = admin(reserve)
  assert.deepEqual(await manager.check(), [
    {
      severity: 'warning',
      code: 'too_many_resources',
      definition: { id: 'visit', version: 2 },
      count: 133,
      limit: 132,
    },
  ])
  assert.deepEqual(
    await manager.check({
      resources: [],
      services: [{ ...seed.services[0], requiredResources: ['staff0'] }],
    }),
    [],
  )
  const api = reserve.forRequest(context)
  await assert.rejects(api.availability.findPlans({ range }), { code: 'too_many_resources' })
  const narrowed = steps.map(({ key, serviceId, resources }) => ({
    id: key,
    serviceId,
    resources: { anyOf: [resources.anyOf[0]] },
  }))
  const [offer] = await api.availability.findPlans({ range, steps: narrowed, limit: 1 })
  assert.equal((await api.bookings.create({ key: 'sale', plan: offer.plan })).status, 'pending')
})

test('explicit transaction binding checks grants before resolving each joined store', () => {
  const reserve = createReserve({ storage: () => assert.fail('independent storage') })
  const context = { scope: 'alpha', principal: 'customer' }
  const scopes = []
  const tx = {
    storage(scope) {
      assert.equal(this, tx)
      scopes.push(scope)
      return { joined: scope === 'alpha' }
    },
  }
  assert.throws(() => reserve.inTransaction({}), { code: 'invalid_storage_factory' })
  const joined = reserve.inTransaction(tx)
  assert.deepEqual(Object.keys(joined), ['forRequest'])
  assert.throws(() => joined.forRequest({ ...context, owner: 'other' }), { code: 'forbidden' })
  assert.deepEqual(scopes, [])
  assert.equal(typeof joined.forRequest(context).bookings.create, 'function')
  const error = { code: 'joined_storage_required', status: 503 }
  assert.throws(() => joined.forRequest({ ...context, scope: 'beta' }), error)
  assert.deepEqual(scopes, ['alpha', 'beta'])
})

test('settings belong to the host and old configuration cannot silently disable policies', () => {
  const storage = () => assert.fail('invalid configuration must not open storage')
  for (const [options, path] of [
    [{ rules: { pendingMs: 1000 } }, 'rules'],
    [{ settings: { maxActivePerOwner: 1 } }, 'settings.maxActivePerOwner'],
    [{ constraints: { holdMs: 1 } }, 'constraints.holdMs'],
    [{ plugins: [{ name: 'clinic', settings: {} }] }, 'plugins[0].settings'],
    [{ transitionPolicies: [] }, 'transitionPolicies'],
    [{ policies: [] }, 'policies'],
    [{ policies: { transition: [() => true] } }, 'policies.transition[0]'],
    [{ policies: { booking: null } }, 'policies.booking'],
    [{ policies: { transitions: [] } }, 'policies.transitions'],
  ]) {
    assert.throws(() => createReserve({ storage, ...options }), { path })
  }
  assert.throws(() => reservationPlugin({ authorize: () => context, pendingMs: 1 }), { path: 'pendingMs' })
  const reserve = createReserve({ storage })
  for (const path of ['settings', 'constraints', 'plugins', 'rules', 'transitionPolicies']) {
    assert.throws(() => reserve.forRequest({ ...context, [path]: {} }), { path })
  }
})

test('host, plugin and request vetoes run in order and replay bypasses both families', async () => {
  const calls = []
  function policies(source) {
    const rule = kind => ({
      code: source + '_' + kind,
      allows() {
        calls.push(source + '_' + kind)
        return true
      },
    })
    return { booking: [rule('plan')], transition: [rule('move')] }
  }
  const store = memoryStorage(catalog())
  const reserve = createReserve({
    storage: () => store, clock, policies: policies('host'),
    plugins: [{ name: 'clinic', policies: policies('plugin') }],
  })
  const api = reserve.forRequest({ scope: 'alpha', principal: 'customer', policies: policies('request') })
  const { id, revision } = await api.bookings.create({ key: 'create', plan: visits([stage]) })
  assert.deepEqual(calls, ['host_plan', 'plugin_plan', 'request_plan'])
  calls.length = 0
  const move = { id, revision, startTime: '2032-01-05T11:00Z', key: 'move' }
  const receipt = await api.bookings.reschedule(move)
  assert.deepEqual(await api.bookings.reschedule(move), receipt)
  assert.deepEqual(calls, ['host_plan', 'plugin_plan', 'request_plan', 'host_move', 'plugin_move', 'request_move'])
})
