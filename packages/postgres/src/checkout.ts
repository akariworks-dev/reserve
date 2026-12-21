import type { Pool, PoolClient } from 'pg'
import { ReservationError } from '@akariworks/reserve/storage'

export type Work<T> = (client: PoolClient, usable: () => boolean, fail: (error: unknown) => void) => Promise<T>

export async function checkout<T>(pool: Pool, work: Work<T>): Promise<T> {
  const client = await pool.connect()
  let active = false
  let discard = false
  let failure: { error: unknown } | undefined
  function fail(error: unknown) {
    failure ??= { error }
  }
  function checkFailure() {
    if (failure) throw failure.error
  }
  // pg forwards errors on idle pooled connections to the pool. While checked
  // out, the client can also emit an error between two awaited statements.
  function disconnected(error: Error) {
    fail(error)
    discard = true
  }
  client.on('error', disconnected)
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    checkFailure()
    active = true
    const usable = () => active && !failure
    const result = await work(client, usable, fail)
    checkFailure()
    active = false
    const end = await client.query('COMMIT')
    if (end.command !== 'COMMIT') throw new ReservationError('transaction_lost', 503)
    return result
  } catch (error) {
    // A failed BEGIN or ambiguous COMMIT leaves the session unsafe to reuse.
    // Only attempt rollback for a live transaction, preserving the first error.
    if (!active) discard = true
    active = false
    if (!discard) {
      try {
        await client.query('ROLLBACK')
      } catch {
        discard = true
      }
    }
    throw error
  } finally {
    client.removeListener('error', disconnected)
    client.release(discard)
  }
}
