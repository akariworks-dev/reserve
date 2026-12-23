import test from 'node:test'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from './fixtures.ts'

async function setup(consumers) {
  const store = memoryStorage(catalog())
  const scope = 'checkout'
  let now = clock()
  const worker = (storage = () => store) =>
    createReserve({
      storage,
      clock: () => now,
      delivery: { leaseMs: 100, retryMs: 50 },
      plugins: [{ name: 'notifications', consumers }],
    })
  const api = worker().forRequest({ scope, principal: 'customer' })
  await api.bookings.create({ key: 'book', plan: visits([stage]) })
  return {
    worker,
    store,
    input: { scope, event: store.inspect().events[0] },
    advance(ms) {
      now += ms
    },
  }
}

test('leases exclude concurrent workers and fence a delayed acknowledgment after takeover', async () => {
  const keys = []
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const { worker, input, advance } = await setup([
    {
      name: 'email',
      async deliver(_, { deliveryId }) {
        keys.push(deliveryId)
        if (keys.length === 1) {
          started.resolve()
          await release.promise
        }
      },
    },
  ])
  const first = worker().outbox.dispatch(input)
  await started.promise
  await assert.rejects(worker().outbox.dispatch(input), { code: 'delivery_in_progress' })
  advance(100)
  await worker().outbox.dispatch(input)
  release.resolve()
  await assert.rejects(first, { code: 'delivery_lease_lost' })
  await worker().outbox.dispatch(input)
  assert.equal(keys.length, 2)
  assert.equal(keys[0], keys[1])
})

test('one offline receiver does not delay others or cause redelivery after restart', async () => {
  const sent = []
  const { worker, input, advance } = await setup([
    {
      name: 'crm',
      deliver() {
        sent.push('crm')
        if (sent.length === 1) throw Error('offline')
      },
    },
    {
      name: 'email',
      deliver() {
        sent.push('email')
      },
    },
  ])
  await assert.rejects(worker().outbox.dispatch(input), /offline/)
  assert.deepEqual(sent, ['crm', 'email'])
  await assert.rejects(worker().outbox.dispatch(input), { code: 'retry_later' })
  advance(50)
  await worker().outbox.dispatch(input)
  await worker().outbox.dispatch(input)
  assert.deepEqual(sent, ['crm', 'email', 'crm'])
})

test('durable workers reject a joined transaction or an event absent in the target scope', async () => {
  const { worker, input, store } = await setup([
    {
      name: 'crm',
      deliver() {
        assert.fail('unexpected delivery')
      },
    },
  ])
  await assert.rejects(worker(() => ({ ...store, joined: true })).outbox.dispatch(input), {
    code: 'independent_storage_required',
  })
  await assert.rejects(worker(() => memoryStorage(catalog())).outbox.dispatch(input), {
    code: 'event_not_found',
  })
  assert.equal(store.inspect().deliveries.size, 0)
})

test('an overflowing lease deadline never starts delivery or persists a lease', async () => {
  const { worker, input, store, advance } = await setup([
    { name: 'crm', deliver: () => assert.fail('unexpected delivery') },
  ])
  advance(Number.MAX_SAFE_INTEGER - clock())
  await assert.rejects(worker().outbox.dispatch(input), { code: 'invalid_clock' })
  assert.equal(store.inspect().deliveries.size, 0)
})
