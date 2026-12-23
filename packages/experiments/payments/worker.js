// Test process only. The parent owns the simulated remote payment service.
import { Pool } from 'pg'
import { createReservationEngine } from '@akariworks/reserve/adapter'
import { createPostgresStorage } from '@akariworks/reserve-postgres'
import { checkout } from './coordinator.js'

const pool = new Pool({ connectionString: process.env.RESERVE_TEST_PG, max: 1 })
const { scope, now, leaseMs, cancellationNoticeMinutes, pendingMs } = await new Promise((resolve) =>
  process.once('message', resolve),
)
const provider = (account, payment) => {
  const invoke = (method, ...args) =>
    new Promise((resolve, reject) => {
      process.once('message', ({ error, result }) =>
        error ? reject(Error(error)) : resolve(result),
      )
      process.send({ method, args, account, payment })
    })
  return {
    read: () => invoke('read'),
    capture: (amount, key) => invoke('capture', amount, key),
    refund: (amount, key) => invoke('refund', amount, key),
    cancel: (key) => invoke('cancel', key),
  }
}
const reserve = (actor, storage = createPostgresStorage(pool, { scope })) =>
  createReservationEngine({
    actor,
    storage,
    clock: () => now,
    cancellationNoticeMinutes,
    pendingMs,
  })
const waitlist = { reserve: { clock: () => now, settings: { pendingMs }, constraints: { cancellationNoticeMinutes } } }
const worker = checkout({ pool, scope, reserve, provider, leaseMs, delayMs: 0, waitlist })
const result = await worker.runOne()
await pool.end()
process.send({ done: result })
process.disconnect()
