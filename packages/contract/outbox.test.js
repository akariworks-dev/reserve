import { verifyOutboxRecovery } from './outbox-recovery.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from './fixtures.ts'

const scope = 'clinic'
const empty = { delivered: 0, skipped: 0, failures: [] }
const first = { plan: visits([stage]), key: 'book' }
function setup() {
  const stores = new Map([
    [scope, memoryStorage(catalog())],
    ['other', memoryStorage(catalog())],
  ])
  let now = clock()
  const config = { storage: (key) => stores.get(key), clock: () => now }
  function writer(outbox = ['mail'], tenant = scope) {
    return createReserve({ ...config, outbox }).forRequest({ scope: tenant, principal: 'customer' })
  }
  function worker(deliver, name = 'mail', observe) {
    return createReserve({
      ...config,
      observe,
      delivery: { leaseMs: 100, retryMs: 50 },
      plugins: [{ name: 'notifications', consumers: [{ name, deliver }] }],
    })
  }
  return {
    writer,
    worker,
    store: stores.get(scope),
    advance(ms) {
      now += ms
    },
  }
}

test('outbox separates management, configured delivery and request capabilities', async () => {
  const store = memoryStorage(catalog())
  const host = createReserve({ storage: () => store, clock, outbox: ['mail'] })
  assert.deepEqual(Object.keys(host).sort(), ['forAdmin', 'forRequest', 'importClaims', 'inTransaction', 'outbox'])
  assert.deepEqual(Object.keys(host.outbox).sort(), ['inspectOutbox', 'listDeadLetters', 'resumeDelivery'])
  const request = host.forRequest({ scope, principal: 'customer' })
  assert.equal('outbox' in request, false)
  assert.equal('outbox' in host.inTransaction({ storage: () => store }), false)
  await request.bookings.create(first)
  const { inspectOutbox } = host.outbox
  assert.equal((await inspectOutbox({ scope, consumer: 'mail' })).pending, 1)
  const sent = []
  const { outbox } = createReserve({
    storage: () => store, clock,
    plugins: [{ name: 'notice', consumers: [{ name: 'mail', deliver: event => sent.push(event) }] }],
  })
  assert.deepEqual(Object.keys(outbox).sort(),
    ['dispatch', 'drainOutbox', 'inspectOutbox', 'listDeadLetters', 'resumeDelivery'])
  assert.equal((await outbox.drainOutbox({ scope })).delivered, 1)
  assert.equal(sent.length, 1)
  assert.equal((await inspectOutbox({ scope, consumer: 'mail' })).pending, 0)
})

test('all outbox methods reject a joined store before reading or writing it', async () => {
  const { outbox } = createReserve({
    storage: () => ({ joined: true, transaction: () => assert.fail('joined transaction') }),
    clock, plugins: [{ name: 'notice', consumers: [{ name: 'mail', deliver: () => assert.fail('delivery') }] }],
  })
  const queue = { scope, consumer: 'mail' }
  const error = { code: 'independent_storage_required', status: 503 }
  await assert.rejects(outbox.inspectOutbox(queue), error)
  await assert.rejects(outbox.listDeadLetters(queue), error)
  await assert.rejects(outbox.resumeDelivery({ ...queue, eventId: 'event', token: 'token' }), error)
  await assert.rejects(outbox.dispatch({ scope, event: { eventId: 'event' } }), error)
  await assert.rejects(outbox.drainOutbox({ scope }), error)
})

test('polling targets only configured consumers and new writes, and isolates scopes and limits', async () => {
  const { writer, worker } = setup()
  assert.throws(() => writer([]), { code: 'invalid_outbox' })
  assert.throws(() => writer(['mail', 'mail']), { code: 'duplicate_consumer' })
  const names = ['mail', 'crm']
  const api = writer(names)
  names.length = 0
  const created = await api.bookings.create(first)
  const other = await writer(['mail'], 'other').bookings.create(first)
  await api.bookings.create({
    key: 'two',
    plan: visits([{ ...stage, startTime: '2032-01-05T11:00Z' }]),
  })
  const seen = []
  const mail = worker((event) => seen.push(event.id))
  const crm = worker((event) => seen.push(event.id), 'crm')
  for (const limit of [0, 1.5, 101])
    await assert.rejects(mail.outbox.drainOutbox({ scope, limit }), { code: 'invalid_limit' })
  await assert.rejects(mail.outbox.drainOutbox({ scope, signal: AbortSignal.abort() }), {
    name: 'AbortError',
  })
  assert.equal((await mail.outbox.drainOutbox({ scope, limit: 1 })).delivered, 1)
  assert.equal((await mail.outbox.drainOutbox({ scope })).delivered, 1)
  assert.deepEqual(await mail.outbox.drainOutbox({ scope }), empty)
  assert.equal((await crm.outbox.drainOutbox({ scope })).delivered, 2)
  assert.equal(seen.filter((x) => x === created.id).length, 2)
  assert.equal(seen.includes(other.id), false)
  assert.deepEqual(await crm.outbox.drainOutbox({ scope: 'other' }), empty)
  assert.equal((await mail.outbox.drainOutbox({ scope: 'other' })).delivered, 1)
  assert.equal(seen.at(-1), other.id)
})

test('enabling the queue leaves earlier events and idempotent replays unscheduled', async () => {
  const { writer, worker, store } = setup()
  const original = createReserve({ storage: () => store, clock }).forRequest({
    scope,
    principal: 'customer',
  })
  const receipt = await original.bookings.create(first)
  const api = writer()
  assert.deepEqual(await api.bookings.create(first), receipt)
  const sent = []
  const w = worker((event) => sent.push(event.revision))
  assert.deepEqual(await w.outbox.drainOutbox({ scope }), empty)
  await api.bookings.confirm({ id: receipt.id, revision: 1, key: 'confirm' })
  assert.equal((await w.outbox.drainOutbox({ scope })).delivered, 1)
  assert.deepEqual(sent, [2])
})

test('cancellation during the final send preserves a successful acknowledgment', async () => {
  const { writer, worker } = setup()
  await writer().bookings.create(first)
  const controller = new AbortController()
  const w = worker(() => controller.abort())
  await assert.rejects(w.outbox.drainOutbox({ scope, signal: controller.signal }), { name: 'AbortError' })
  assert.deepEqual(await w.outbox.drainOutbox({ scope }), empty)
})

test('manual dispatch cannot bypass a queued predecessor and shares acknowledgments with polling', async () => {
  const { writer, worker, store } = setup()
  const api = writer()
  const { id } = await api.bookings.create(first)
  await api.bookings.confirm({ id, revision: 1, key: 'confirm' })
  const [booked, confirmed] = store.inspect().events
  const sent = []
  const w = worker((event) => sent.push(event.action))
  await assert.rejects(w.outbox.dispatch({ scope, event: confirmed }), { code: 'prior_delivery_pending' })
  await w.outbox.dispatch({ scope, event: booked })
  assert.equal((await w.outbox.drainOutbox({ scope })).delivered, 1)
  await w.outbox.dispatch({ scope, event: confirmed })
  assert.deepEqual(sent, ['create', 'confirm'])
})

test('a concurrent poll rechecks its candidates under the delivery lock', async () => {
  const { writer, worker } = setup()
  await writer().bookings.create(first)
  const sent = []
  const client = worker((event) => sent.push(event.eventId))
  const results = await Promise.all([client.outbox.drainOutbox({ scope }), client.outbox.drainOutbox({ scope })])
  assert.equal(sent.length, 1)
  assert.deepEqual(results.map((r) => r.delivered).sort(), [0, 1])
  assert.equal(
    results.reduce((sum, r) => sum + r.skipped, 0),
    1,
  )
  for (const r of results) assert.deepEqual(r.failures, [])
})

test('lease takeover fences a stale worker and releases only one successor', async () => {
  const { writer, worker, advance } = setup()
  const api = writer()
  const { id } = await api.bookings.create(first)
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const keys = []
  const observations = []
  const stale = worker(
    async (event, { deliveryId }) => {
      keys.push(deliveryId)
      started.resolve()
      await finish.promise
    },
    'mail',
    (event) => observations.push(event.outcome),
  )
  const pending = stale.outbox.drainOutbox({ scope })
  await started.promise
  await api.bookings.confirm({ id, revision: 1, key: 'confirm' })
  await api.bookings.cancel({ id, revision: 2, key: 'cancel' })
  const seen = []
  const next = worker((event, { deliveryId }) => {
    seen.push(event.revision)
    keys.push(deliveryId)
  })
  assert.deepEqual(await next.outbox.drainOutbox({ scope }), empty)
  advance(100)
  assert.equal((await next.outbox.drainOutbox({ scope })).delivered, 1)
  finish.resolve()
  const result = await pending
  assert.equal(result.failures[0].error.code, 'delivery_lease_lost')
  assert.deepEqual(observations, ['lease_lost'])
  assert.equal(keys[0], keys[1])
  for (let i = 0; i < 2; i++) assert.equal((await next.outbox.drainOutbox({ scope })).delivered, 1)
  assert.deepEqual(seen, [1, 2, 3])
  assert.deepEqual(await next.outbox.drainOutbox({ scope }), empty)
})

test('a target disabled for one revision has no gap to fill when re-enabled', async () => {
  const { writer, worker } = setup()
  const api = writer()
  const { id } = await api.bookings.create(first)
  await writer(['other']).bookings.confirm({ id, revision: 1, key: 'confirm' })
  await api.bookings.cancel({ id, revision: 2, key: 'cancel' })
  const sent = []
  const w = worker((event) => sent.push(event.revision))
  for (let i = 0; i < 2; i++) await w.outbox.drainOutbox({ scope })
  assert.deepEqual(sent, [1, 3])
})

test('memory isolates changed maps and nested job data until commit', async () => {
  const { writer, store } = setup()
  const { id } = await writer().bookings.create(first)
  const before = store.inspect()
  const [key] = before.deliveries.keys()
  await assert.rejects(store.transaction(async tx => {
    const claim = await tx.claim(id)
    claim.lines[0].units++
    claim.revision++
    await tx.save(claim)
    const delivery = await tx.delivery(key)
    delivery.job.dueAt = null
    await tx.setDelivery(key, delivery)
    delivery.job.dueAt = clock()
    assert.deepEqual(await tx.dueDeliveries(['mail'], clock(), 1), [])
    assert.deepEqual(store.inspect(), before)
    throw Error('abort')
  }), /abort/)
  assert.deepEqual(store.inspect(), before)
  await store.transaction(async tx => {
    const [job] = await tx.dueDeliveries(['mail'], clock(), 1)
    job.dueAt = null
    const head = await tx.queueHead('mail', id)
    assert.equal(head.dueAt, clock())
    head.revision++
  })
  assert.deepEqual(store.inspect(), before)
})

test('memory outbox recovers across rollback, takeover and lost commit response', async () => {
  const store = memoryStorage({ resources: [], services: [] })
  await verifyOutboxRecovery(scope, store, store)
})
