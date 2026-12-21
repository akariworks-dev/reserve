import { verifySeriesOccupancy } from './series-occupancy.ts'
import { verifyJournalConflicts, verifyTransactionLifetime } from './transaction-lifetime.ts'
import { bookingWindowPolicy } from '@akariworks/reserve-booking-window'
import assert from 'node:assert/strict'
import test from 'node:test'
import { capacityConflicts, createEventDispatcher, createReserve } from '@akariworks/reserve'
import { operations } from '@akariworks/reserve-contracts'
import { createReserveClient } from '@akariworks/reserve-sdk'
import { memoryStorage, verifyStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage, visits } from './fixtures.js'

const identity = { scope: 'alpha', principal: 'customer' }
const request = { ...query, resources: { allOf: ['staff0', 'staff1'] }, projection: 'first' }
const parallel = visits([stage, { ...stage, resource: 'staff1' }])

test('capacityConflicts reports future peaks only for the requested resources', () => {
  const rows = [
    { resource: 'staff', blockedStart: 0, blockedEnd: 10, units: 5 },
    { resource: 'staff', blockedStart: 5, blockedEnd: 20, units: 2 },
    { resource: 'staff', blockedStart: 15, blockedEnd: 25, units: 1 },
    { resource: 'staff', blockedStart: 20, blockedEnd: 30, units: 2 },
    { resource: 'other', blockedStart: 10, blockedEnd: 30, units: 4 },
  ]
  const check = quantity => capacityConflicts([{ id: 'staff', quantity }], rows, 10)
  assert.deepEqual(check(2), [{ resource: 'staff', quantity: 2, peak: 3 }])
  assert.deepEqual(check(3), [])
  rows[2].expiresAt = 10
  assert.deepEqual(check(2), [])
  rows[2].expiresAt = NaN
  assert.throws(() => check(2), { code: 'invalid_occupancy', status: 503 })
})

test('one offer is immediately usable for evaluation, hold and conversion without disclosing the pool', async () => {
  const store = memoryStorage(catalog())
  const reserve = createReserve({ storage: () => store, clock })
  const api = reserve.forRequest(identity)
  const [offer] = await api.availability.search(request)
  assert.deepEqual(offer.plan.steps[0].resourceIds, ['staff0', 'staff1'])
  assert.deepEqual(await api.availability.evaluate({ plan: parallel }), { available: false, reason: 'slot_taken' })
  await assert.rejects(api.holds.create({ plan: parallel, key: 'independent' }), { code: 'slot_taken' })
  assert.deepEqual(await api.availability.evaluate({ plan: offer.plan }), { available: true })
  assert.equal(store.inspect().events.length, 0)
  const held = await api.holds.create({ plan: offer.plan, key: 'team' })
  await assert.rejects(api.bookings.get({ id: held.id }), { code: 'not_found' })
  const visit = await api.holds.convert({ id: held.id, revision: held.revision, key: 'buy' })
  const view = await api.bookings.get({ id: visit.id })
  assert.deepEqual(view, { ...visit, plan: offer.plan })
  assert.equal((await store.claim(visit.id)).lines.length, 3)
  assert.equal((await api.availability.evaluate({ plan: offer.plan })).available, false)
  assert.equal((await api.availability.evaluate({ plan: offer.plan, excludeReservationId: visit.id })).available, true)
})

test('delegation separates beneficiary from principal and scopes receipt replay', async () => {
  const stores = { alpha: memoryStorage(catalog()), beta: memoryStorage(catalog()) }
  const reserve = createReserve({ storage: scope => stores[scope], clock })
  const agent = { scope: 'alpha', principal: 'reception', owner: 'customer' }
  assert.throws(() => reserve.forRequest(agent), { code: 'forbidden' })
  const verified = { ...agent, grants: { actForOwner: true } }
  const admin = reserve.forRequest(verified)
  const input = { plan: visits([stage]), key: 'key' }
  const receipt = await admin.bookings.create(input)
  const { id, revision } = receipt
  assert.equal(stores.alpha.inspect().events[0].principal, 'reception')
  assert.equal((await stores.alpha.claim(id)).actor, 'customer')
  await assert.rejects(reserve.forRequest({ ...verified, owner: 'other' }).bookings.create(input), { code: 'key_reused' })
  await assert.rejects(reserve.forRequest({ ...identity, scope: 'beta' }).bookings.get({ id }), { code: 'not_found' })
  await assert.rejects(reserve.forRequest({ ...identity, principal: 'other' }).bookings.get({ id }), { code: 'not_found' })
  const customer = reserve.forRequest(identity)
  await customer.bookings.cancel({ id, revision, key: 'key' })
  assert.deepEqual(await admin.bookings.create(input), receipt)
  assert.equal((await customer.bookings.get({ id })).status, 'cancelled')
})

test('a clock advancing during occupancy read is observed by the policy and receipt', async () => {
  const store = memoryStorage(catalog())
  let now = Date.parse(stage.startTime) - 3600000
  const storage = () => ({
    ...store,
    transaction: run => store.transaction(tx => run({
      ...tx, busy: async (...args) => { const result = await tx.busy(...args); now += 1000; return result },
    })),
  })
  const api = createReserve({
    storage, clock: () => now, policies: [bookingWindowPolicy({ minimumNoticeMinutes: 60 })],
  }).forRequest(identity)
  const plan = visits([stage])
  assert.equal((await api.availability.evaluate({ plan })).available, true)
  await assert.rejects(api.bookings.create({ plan, key: 'late' }), { code: 'policy_denied' })
  assert.equal(store.inspect().claims.size, 0)
  now -= 5000
  await api.bookings.create({ plan, key: 'late' })
  assert.equal(store.inspect().events[0].occurredAt, now)
})

test('fixed path, summary, full evaluation and mutation expose the same immutable step context', async () => {
  const store = memoryStorage(catalog())
  const seen = []
  const rule = { code: 'group_size', allows({ steps, allocations }) {
    assert.ok(Object.isFrozen(steps) && Object.isFrozen(steps[0]) && Object.isFrozen(steps[0].resourceIds))
    assert.ok(allocations.every(l => l.stepId === steps[0].id))
    if (steps[0].startTime === stage.startTime) seen.push(steps)
    return steps.every(s => s.guestCount <= 2)
  } }
  const reserve = createReserve({ storage: () => store, clock, policies: [rule] })
  assert.throws(() => reserve.forRequest({ ...identity, policies: [rule] }), /unique/)
  const api = reserve.forRequest(identity)
  const [offer] = await api.availability.search(request)
  await api.availability.search({ ...request, projection: 'summary' })
  await api.availability.evaluate({ plan: offer.plan })
  await api.availability.check({ serviceId: 'visit', resourceIds: offer.resources, startTime: offer.startTime })
  await api.bookings.create({ plan: offer.plan, key: 'visit' })
  assert.equal(seen.length, 5)
  for (const steps of seen) assert.deepEqual(steps, offer.plan.steps)
  assert.deepEqual(await api.availability.search({ ...request, guestCount: 3 }), [])
})

test('catalog administration is gated and capacity conflicts roll back the patch', async () => {
  const store = memoryStorage({ resources: [], services: [] })
  const reserve = createReserve({ clock, storage: () => store })
  assert.throws(() => reserve.forAdmin(identity), { code: 'forbidden' })
  const admin = reserve.forAdmin({ scope: 'alpha', grants: { manageCatalog: true } })
  const seed = catalog()
  const pool = seed.resources.at(-1)
  pool.quantity = 2
  await admin.catalog.apply(seed)
  const api = reserve.forRequest(identity)
  await api.bookings.create({ plan: parallel, key: 'both' })
  pool.quantity = 1
  await assert.rejects(admin.catalog.apply(seed), { code: 'capacity_conflict' })
  assert.equal((await store.resources(['pool'])).get('pool').quantity, 2)
  const change = { resourceId: 'staff0', schedules: [], revision: 0 }
  assert.equal(await admin.schedules.replace(change), 1)
  await assert.rejects(admin.schedules.replace(change), { code: 'stale_schedule' })
})

test('delivery retries keep a stable key per consumer and never run during a write', async () => {
  const store = memoryStorage(catalog())
  const keys = new Set()
  let failed = false
  const dispatch = createEventDispatcher(['mail', 'crm'].map(name => ({
    name, async deliver(event, { deliveryId }) {
      assert.ok(Object.isFrozen(event))
      keys.add(deliveryId)
      if (!failed && name === 'crm') { failed = true; throw Error('offline') }
    },
  })))
  const api = createReserve({ storage: () => store, clock }).forRequest(identity)
  await api.bookings.create({ plan: visits([stage]), key: 'one' })
  assert.equal(keys.size, 0)
  const input = { scope: 'alpha', event: store.inspect().events[0] }
  await assert.rejects(dispatch(input), /offline/)
  await dispatch(input)
  assert.equal(keys.size, 2)
})

test('SDK and engine expose exactly the operations in the browser contract', () => {
  const engine = createReserve({ storage: () => memoryStorage(catalog()) }).forRequest(identity)
  const expected = operations.map(row => row.operation).sort()
  for (const api of [engine, createReserveClient()]) {
    const names = Object.entries(api).flatMap(([group, methods]) => Object.keys(methods).map(key => group + '.' + key))
    assert.deepEqual(names.sort(), expected)
  }
})

test('in-memory transaction lifetime', () => verifyTransactionLifetime(memoryStorage({ services: [], resources: [] })))
test('in-memory journal conflicts', () => verifyJournalConflicts(memoryStorage({ services: [], resources: [] })))
test('memory series occupancy', () => {
  const store = memoryStorage({ resources: [], services: [] })
  return verifySeriesOccupancy(store, work => store.transaction(work))
})
test('in-memory storage contract', () => verifyStorage(memoryStorage({ services: [], resources: [] })))

test('memory rejects duplicate inserts and updates to missing catalog rows', async () => {
  const seed = catalog()
  const store = memoryStorage(seed)
  for (const kind of ['services', 'resources']) {
    const row = seed[kind][0]
    const before = await store[kind]([row.id])
    await assert.rejects(store.transaction(tx => tx.insertCatalog(kind, row)), { code: 'catalog_changed' })
    await assert.rejects(store.transaction(tx => tx.updateCatalog(kind, { ...row, id: 'absent' })),
      { code: 'catalog_changed' })
    assert.deepEqual(await store[kind]([row.id, 'absent']), before)
  }
})

test('a suspended enqueue prevents the entire memory transaction from committing', async () => {
  const gate = Promise.withResolvers()
  const store = memoryStorage({
    ...catalog(), beforeEnqueue: event => event.eventId === 'late' ? gate.promise : undefined,
  })
  const lost = { code: 'transaction_lost', status: 503 }
  const receipt = { id: 'visit', revision: 1, status: 'pending', expiresAt: null }
  const event = { ...receipt, principal: 'customer', action: 'create', occurredAt: clock() }
  let pending
  const work = store.transaction(async tx => {
    await tx.record('customer', 'key', { intent: 'create', receipt })
    pending = tx.enqueue({ ...event, eventId: 'late' })
    await tx.enqueue({ ...event, eventId: 'ready' })
  })
  await assert.rejects(work, lost)
  assert.equal(store.inspect().commands.size, 0)
  gate.resolve()
  await assert.rejects(pending, lost)
  assert.deepEqual(store.inspect().events, [])
})
