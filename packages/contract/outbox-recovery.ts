/// <reference lib="es2024.promise" />
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import type { Storage } from '@akariworks/reserve/storage'
import { catalog, clock, stage, visits } from './fixtures.ts'

// Both handles must see the same fresh scope. Pause only the consumer,
// outside storage transactions, so this also exercises serialized SQLite.
export async function verifyOutboxRecovery(scope: string, first: Storage, second: Storage) {
  let now = clock()
  const config = { storage: () => first, clock: () => now }
  const writer = createReserve({ ...config, outbox: ['mail', 'audit'] })
  await writer.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const { bookings } = writer.forRequest({ scope, principal: 'customer' })
  const { id, revision } = await bookings.create({ key: 'create', plan: visits([stage]) })
  const confirmed = await bookings.confirm({ id, revision, key: 'confirm' })
  await bookings.cancel({ id, revision: confirmed.revision, key: 'cancel' })

  const attempts: [number, string][] = []
  const audit: [number, string][] = []
  function poll(store: Storage, send: () => void | Promise<void> = () => {}, name: 'mail' | 'audit' = 'mail', signal?: AbortSignal) {
    const worker = createReserve({
      storage: () => store, clock: config.clock, delivery: { leaseMs: 100, maxAttempts: name === 'audit' ? 1 : undefined },
      plugins: [{ name: 'notify', consumers: [{
        name,
        deliver(event, { deliveryId }) {
          const log = name === 'mail' ? attempts : audit
          log.push([event.revision, deliveryId])
          return send()
        },
      }] }],
    })
    return worker.outbox.drainOutbox!({ scope, signal })
  }
  async function check(pending: number, blocked: number, leased: number, due: number) {
    const reader = createReserve({ storage: () => second, clock: config.clock })
    const stats = await reader.outbox.inspectOutbox({ scope, consumer: 'mail' })
    assert.deepEqual([stats.pending, stats.blocked, stats.leased, stats.due], [pending, blocked, leased, due])
  }

  // Interrupt only the transaction after the external effect. Pass through
  // the original transaction so adapter-specific write paths stay enabled.
  async function interrupt(boundary: 'before' | 'after') {
    let sent = false
    const lost = Error(boundary + ' commit')
    const stop = new AbortController()
    const pending = poll({
      ...first,
      async transaction(run) {
        const result = await first.transaction(async tx => {
          const value = await run(tx)
          if (sent && boundary === 'before') {
            stop.abort()
            throw lost
          }
          return value
        })
        if (sent) throw lost
        return result
      },
    }, () => { sent = true }, 'mail', stop.signal)
    // An abort during rollback must not hide a failed acknowledgment.
    if (boundary === 'before') return assert.rejects(pending, error => error === lost)
    const report = await pending
    assert.equal(report.failures.length, 1)
    assert.equal(report.failures[0].error, lost)
  }

  const empty = { delivered: 0, skipped: 0, failures: [] }
  // A stopped consumer still needs every revision after its peer has finished.
  const queue = { scope, consumer: 'audit' }
  const pollAudit = (send?: () => void) => poll(second, send, 'audit')
  const offline = Error('offline')
  const failed = await pollAudit(() => { throw offline })
  assert.equal(failed.failures[0].error, offline)
  await interrupt('before')
  await check(3, 2, 1, 0)
  now += 99
  assert.deepEqual(await poll(second), empty)
  now++
  assert.deepEqual(await poll(second), { ...empty, delivered: 1 })
  await check(2, 1, 0, 1)

  async function pause(store: Storage) {
    const ready = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const done = poll(store, () => {
      ready.resolve()
      return finish.promise
    })
    await Promise.race([ready.promise, done.then(report => assert.fail(JSON.stringify(report)))])
    return () => { finish.resolve(); return done }
  }
  const stale = await pause(first)
  now += 100
  const replacement = await pause(second)
  const late = await stale()
  assert.equal(late.failures.length, 1)
  const { error } = late.failures[0]
  assert(error instanceof Error && 'code' in error)
  assert.equal(error.code, 'delivery_lease_lost')
  await check(2, 1, 1, 0)
  assert.deepEqual(await poll(first), empty)
  assert.deepEqual(await replacement(), { ...empty, delivered: 1 })
  await check(1, 0, 0, 1)

  await interrupt('after')
  now += 100
  await check(0, 0, 0, 0)
  assert.deepEqual(await poll(second), empty)
  assert.deepEqual(attempts.map(([revision]) => revision), [1, 1, 2, 2, 3])
  assert.equal(attempts[0][1], attempts[1][1])
  assert.equal(attempts[2][1], attempts[3][1])
  assert.equal(new Set(attempts.map(([, key]) => key)).size, 3)

  const stats = await writer.outbox.inspectOutbox(queue)
  assert.deepEqual([stats.pending, stats.dead, stats.blocked, stats.due], [3, 1, 2, 0])
  assert.deepEqual(await pollAudit(), empty)
  const [letter] = await writer.outbox.listDeadLetters(queue)
  assert.equal(letter.eventId, failed.failures[0].eventId)
  await writer.outbox.resumeDelivery({ scope, ...letter })
  for (let i = 0; i < 3; i++)
    assert.deepEqual(await pollAudit(), { ...empty, delivered: 1 })
  assert.deepEqual(audit.map(([revision]) => revision), [1, 1, 2, 3])
  assert.equal(audit[0][1], audit[1][1])
  assert.equal(new Set([...attempts, ...audit].map(([, key]) => key)).size, 6)
  assert.equal((await writer.outbox.inspectOutbox(queue)).pending, 0)
}
