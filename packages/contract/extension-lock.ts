import assert from 'node:assert/strict'
import { Pool, type PoolClient } from 'pg'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import { waitForLock } from './postgres-lock.ts'

// Hold the exact advisory key used by a 1.7 writer on a different connection.
// A rolling deployment must serialize even when the new writer replays a receipt.
export async function behindLegacyLock<T>(
  pool: Pool,
  connectionString: string,
  acquire: (client: PoolClient) => Promise<unknown>,
  run: (worker: Pool) => Promise<T>,
) {
  const worker = new Pool({ connectionString, max: 1, idleTimeoutMillis: 0 })
  let pending: Promise<T> | undefined
  try {
    const { rows: [{ pid }] } = await worker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    await withPostgresTransaction(pool, async ({ client }) => {
      await acquire(client)
      pending = run(worker)
      await waitForLock(client, pending, { waiter: pid, operation: '1.7 replay', advisory: true })
    })
    assert.ok(pending)
    return await pending
  } finally {
    await pending?.catch(() => {})
    await worker.end()
  }
}
