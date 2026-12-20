import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Pool, PoolClient } from 'pg'

// A schema installer or another suite may be waiting on the same blocker.
// Observe both sessions and propagate a failed operation before timing out.
export async function waitForLock(
  observer: PoolClient | Pool,
  pending: Promise<unknown>,
  { waiter, blocker, operation, advisory = false }: {
    waiter: number
    blocker?: number
    operation: string
    advisory?: boolean
  },
) {
  let settled = false
  pending.then(() => { settled = true }, () => { settled = true })
  const deadline = performance.now() + 5000
  do {
    if (settled) {
      await pending
      assert.fail(`${operation} finished without waiting for the lock`)
    }
    const { rowCount } = await observer.query(`
      SELECT 1 FROM pg_locks
      WHERE pid = $1 AND NOT granted AND (NOT $3::boolean OR locktype = 'advisory')
        AND coalesce($2::int, pg_backend_pid()) = ANY(pg_blocking_pids(pid))`,
      [waiter, blocker, advisory])
    if (rowCount) return
    await sleep(10)
  } while (performance.now() < deadline)
  assert.fail(`${operation} on backend ${waiter} did not wait for ${blocker ?? 'the observer'} within 5 seconds`)
}
