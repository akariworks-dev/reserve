import test from 'node:test'
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { PermanentDeliveryError } from '@akariworks/reserve/extensions'
import { webhooks } from '@akariworks/reserve-webhooks'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from './fixtures.ts'

const scope = 'clinic'
const consumer = 'crm'
const queue = { scope, consumer }
async function setup(deliver, delivery, plugin) {
  let now = clock()
  const store = memoryStorage(catalog())
  const reserve = () =>
    createReserve({
      storage: () => store,
      clock: () => now,
      delivery,
      outbox: [consumer],
      plugins: [plugin ?? { name: 'notify', consumers: [{ name: consumer, deliver }] }],
    })
  await reserve()
    .forRequest({ scope, principal: 'customer' })
    .bookings.create({ key: 'book', plan: visits([stage]) })
  return {
    reserve, store,
    advance: (ms) => {
      now += ms
    },
    poll: (signal) => reserve().outbox.drainOutbox({ scope, signal }),
    list: () => reserve().outbox.listDeadLetters(queue),
    event: store.inspect().events[0],
    current: () => [...store.inspect().deliveries.values()][0],
  }
}
function offline() {
  throw Error('offline')
}

test('backoff survives restarts, caps the delay and stops on the last failure', async () => {
  const { poll, list, advance, reserve, event } = await setup(offline, {
    maxAttempts: 4,
    retryMs: 100,
    maxRetryMs: 250,
    jitter: 0,
  })
  for (const wait of [100, 200, 250]) {
    assert.equal((await poll()).failures.length, 1)
    advance(wait - 1)
    assert.equal((await poll()).failures.length, 0)
    advance(1)
  }
  assert.equal((await poll()).failures.length, 1)
  advance(86400000)
  assert.equal((await poll()).failures.length, 0)
  const [dead] = await list()
  assert.equal(dead.failures, 4)
  assert.equal(dead.stoppedAt - dead.firstFailedAt, 550)
  assert.equal(dead.reason, 'exhausted')
  await assert.rejects(reserve().outbox.dispatch({ scope, event }), { code: 'delivery_stopped' })
  await assert.rejects(reserve().outbox.listDeadLetters({ ...queue, limit: 0 }), { code: 'invalid_limit' })
  await assert.rejects(reserve().outbox.resumeDelivery({ scope, ...dead, consumer: 'other' }), {
    code: 'stale_dead_letter',
  })
})

test('default retry does not hammer a failed receiver and jitter stays in bounds', async () => {
  let sends = 0
  const { poll, current } = await setup(() => {
    sends++
    offline()
  })
  for (let i = 0; i < 100; i++) await poll()
  assert.equal(sends, 1)
  const delay = current().after - clock()
  assert(delay >= 750 && delay <= 1000)
})

test('an aborted send leaves the failure budget intact', async () => {
  const controller = new AbortController()
  const { poll, list, advance } = await setup(
    () => {
      controller.abort()
      offline()
    },
    { maxAttempts: 1 },
  )
  await assert.rejects(poll(controller.signal), { name: 'AbortError' })
  assert.deepEqual(await list(), [])
  advance(1000)
  await poll()
  assert.equal((await list())[0].failures, 1)
})

test('shutdown during the journal write preserves the completed webhook attempt', async () => {
  for (const [status, expected] of [[204, 'delivered'], [400, 'dead'], [503, 'retry']]) {
    const controller = new AbortController()
    const plugin = webhooks({
      name: consumer, endpoint: 'https://example.test/events', secret: 'private-secret-key',
      fetch: async () => {
        const transaction = store.transaction
        store.transaction = work => {
          controller.abort()
          return transaction(work)
        }
        return new Response(null, { status })
      },
    })
    const { store, poll, current } = await setup(undefined, { jitter: 0 }, plugin)
    await assert.rejects(poll(controller.signal), { name: 'AbortError' })
    assert.equal(current().status, expected)
    if (status === 400) assert.equal(current().job.dead.reason, 'permanent')
    if (status === 503) {
      assert.equal(current().job.failures, 1)
      assert.equal(current().after, clock() + 1000)
    }
  }
})

test('consumers can reject a delivery permanently and webhook throttling remains retryable', async () => {
  const custom = await setup(() => {
    throw new PermanentDeliveryError('invalid recipient')
  })
  await custom.poll()
  assert.equal((await custom.list())[0].reason, 'permanent')
  for (const status of [400, 401, 404, 408, 425, 429, 503]) {
    const plugin = webhooks({
      name: consumer,
      endpoint: 'https://example.test/events',
      secret: 'private-secret-key',
      fetch: async () => new Response(null, { status }),
    })
    const { poll, current } = await setup(undefined, undefined, plugin)
    assert.equal((await poll()).failures.length, 1)
    assert.equal(current().status, [400, 401, 404].includes(status) ? 'dead' : 'retry')
  }
})

test('invalid retry options fail at worker setup', async () => {
  for (const options of [{ retryMs: null }, { maxRetryMs: null }, { maxAttempts: 0 }, { jitter: 2 }, { maxRetryMs: 5, retryMs: 10 }]) {
    await assert.rejects(setup(offline, options), { code: 'invalid_delivery' })
  }
})

test('permanent delivery errors survive separate module instances without matching ordinary errors by name', async () => {
  const other = await import('../engine/dist/retry.js?independent')
  assert.notEqual(other.PermanentDeliveryError, PermanentDeliveryError)
  const permanent = await setup(() => {
    throw new other.PermanentDeliveryError('stop')
  })
  await permanent.poll()
  assert.equal((await permanent.list())[0]?.reason, 'permanent')
  const temporary = await setup(() => {
    throw Object.assign(Error('again'), { name: 'PermanentDeliveryError' })
  })
  await temporary.poll()
  assert.equal(temporary.current().status, 'retry')
})

test('discarding the webhook body cannot override the HTTP delivery result', async () => {
  for (const [status, outcome] of [[200, 'delivered'], [410, 'dead'], [503, 'retry']]) {
    let cancelled = 0
    const plugin = webhooks({
      name: consumer,
      endpoint: 'https://example.test/events',
      secret: 'private-secret-key',
      fetch: async () => new Response(new ReadableStream({
        cancel() { cancelled++; throw Error('body cleanup failed') },
      }), { status }),
    })
    const { poll, current } = await setup(undefined, undefined, plugin)
    const result = await poll()
    assert.equal(cancelled, 1)
    assert.equal(current().status, outcome)
    if (status === 200) assert.equal(result.delivered, 1)
    else assert.match(result.failures[0].error.message, new RegExp('HTTP ' + status))
  }
})

test('a stalled webhook body cancellation cannot hold a successful delivery past its lease', async () => {
  const started = Promise.withResolvers()
  const cleanup = Promise.withResolvers()
  let sends = 0
  const plugin = webhooks({
    name: consumer,
    endpoint: 'https://example.test/events',
    secret: 'private-secret-key',
    fetch: async () => {
      if (++sends > 1) return new Response(null)
      return new Response(new ReadableStream({
        cancel() {
          started.resolve()
          return cleanup.promise
        },
      }))
    },
  })
  const { poll, advance, current } = await setup(undefined, { leaseMs: 100 }, plugin)
  const first = poll()
  try {
    await Promise.race([started.promise, first.then(() => assert.fail('body was not cancelled'))])
    await new Promise(resolve => setImmediate(resolve))
    advance(101)
    const second = await poll()
    assert.equal(sends, 1)
    assert.equal(second.delivered, 0)
    assert.equal(current().status, 'delivered')
  } finally {
    cleanup.reject(Error('late cleanup failure'))
    await first
  }
  assert.equal((await first).delivered, 1)
})
