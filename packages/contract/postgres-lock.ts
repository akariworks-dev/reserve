import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

type LockObserver = {
  query(sql: string, parameters: (string | number | boolean | undefined)[]): Promise<{ rows: { started: number }[] }>
}

// A separate process identifies its single connection by a unique application name.
type Target = { waiter: number; blocker?: number } | { application: string; blocker: number }

export async function waitForLock(
  observer: LockObserver,
  pending: Promise<unknown>,
  target: Target & { operation: string; advisory?: boolean; measure?: boolean },
) {
  const { blocker, operation, advisory = false, measure = false } = target
  const pid = 'waiter' in target ? '$1' : '(SELECT pid FROM pg_stat_activity WHERE application_name = $1)'
  const waiter = 'waiter' in target ? target.waiter : target.application
  let settled = false
  pending.then(() => { settled = true }, () => { settled = true })
  const deadline = performance.now() + 5000
  while (!settled) {
    if (performance.now() >= deadline) {
      assert.fail(`${operation} on backend ${waiter} did not wait for ${blocker ?? 'the observer'} within 5 seconds`)
    }
    const { rows } = await observer.query(`
      SELECT (extract(epoch FROM waitstart) * 1000)::float8 AS started FROM pg_locks
      WHERE pid = ${pid} AND NOT granted AND waitstart IS NOT NULL
        AND (NOT $3::boolean OR locktype = 'advisory')
        AND coalesce($2::int, pg_backend_pid()) = ANY(pg_blocking_pids(pid))`,
      [waiter, blocker, advisory])
    if (settled) break
    if (rows.length) return rows[0].started
    // Sleeping while the writer holds the row would inflate the benchmark.
    if (!measure) await sleep(10)
  }
  await pending
  assert.fail(`${operation} finished without waiting for the lock`)
}
