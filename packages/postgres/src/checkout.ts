import type { Pool, PoolClient } from 'pg'
import { ReservationError } from '@akariworks/reserve/storage'

export type Work<T> = (client: PoolClient, usable: () => boolean, fail: (error: unknown) => void) => Promise<T>

export function session(client: PoolClient) {
  let state: 'unknown' | 'active' | 'done' = 'unknown'
  let broken = false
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
    broken = true
  }
  client.on('error', disconnected)
  return {
    client, fail, checkFailure,
    usable: () => state === 'active' && !failure,
    async begin() {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
      state = 'active'
    },
    async commit() {
      checkFailure()
      // Never roll back or reuse a client after an ambiguous COMMIT.
      state = 'unknown'
      const end = await client.query('COMMIT')
      if (end.command !== 'COMMIT') throw new ReservationError('transaction_lost', 503)
      state = 'done'
    },
    async close() {
      if (state === 'active' && !broken) {
        state = 'unknown'
        try {
          const end = await client.query('ROLLBACK')
          if (end.command === 'ROLLBACK') state = 'done'
        } catch {
          // Preserve the original failure and evict this session.
        }
      }
      client.removeListener('error', disconnected)
      client.release(broken || state !== 'done')
    },
  }
}

export async function checkout<T>(pool: Pool, work: Work<T>): Promise<T> {
  const tx = session(await pool.connect())
  try {
    await tx.begin()
    tx.checkFailure()
    const result = await work(tx.client, tx.usable, tx.fail)
    await tx.commit()
    return result
  } finally {
    await tx.close()
  }
}
