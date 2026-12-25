import assert from 'node:assert/strict'
import test from 'node:test'
import { Effect, Fiber } from 'effect'
import { TestClock } from 'effect/testing'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from '../../contract/fixtures.ts'
import { poll, worker } from './worker.ts'

const scope = 'clinic'
const empty = { delivered: 0, skipped: 0, failures: [] }

test('polls sequentially on virtual time and stops on scope close', async () => {
  let calls = 0
  const run = worker(async () => { calls++; return empty }, { scope }, 1000)
  await Effect.runPromise(Effect.gen(function* () {
    yield* Effect.scoped(Effect.gen(function* () {
      yield* Effect.forkScoped(run)
      yield* TestClock.adjust(999)
      assert.equal(calls, 1)
      yield* TestClock.adjust(1)
      assert.equal(calls, 2)
    }))
    yield* TestClock.adjust(5000)
    assert.equal(calls, 2)
  }).pipe(Effect.provide(TestClock.layer())))
})

test('infrastructure errors terminate polling without an implicit retry', async () => {
  let calls = 0
  const failure = new Error('offline')
  const result = await Effect.runPromise(Effect.flip(worker(async () => {
    calls++
    throw failure
  }, { scope }, 1000)))
  assert.equal(result, failure)
  assert.equal(calls, 1)
})

test('interruption waits for the current handler and the durable acknowledgment', { timeout: 5000 }, async () => {
  const store = memoryStorage(catalog())
  const config = { storage: () => store, clock }
  const api = createReserve({ ...config, outbox: ['mail'] }).forRequest({ scope, principal: 'customer' })
  await api.bookings.create({ plan: visits([stage]), key: 'one' })
  let sent = 0
  const started = Promise.withResolvers<void>()
  const aborted = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const { outbox } = createReserve({
    ...config, plugins: [{ name: 'notice', consumers: [{ name: 'mail', async deliver(_, { signal }) {
      sent++
      signal!.addEventListener('abort', () => aborted.resolve(), { once: true })
      started.resolve()
      await finish.promise
    } }] }],
  })
  const drain = outbox.drainOutbox!
  const fiber = Effect.runFork(worker(drain, { scope }, 1000))
  await started.promise
  let stopped = false
  const stopping = Effect.runPromise(Fiber.interrupt(fiber)).then(() => { stopped = true })
  await aborted.promise
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stopped, false)
  finish.resolve()
  await stopping
  assert.equal((await outbox.inspectOutbox({ scope, consumer: 'mail' })).pending, 0)
  assert.deepEqual(await Effect.runPromise(poll(drain, { scope })), empty)
  assert.equal(sent, 1)
})
