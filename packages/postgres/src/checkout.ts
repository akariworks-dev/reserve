import type { Pool, PoolClient } from 'pg'
import { ReservationError } from '@akariworks/reserve/storage'

type Work<T> = (client: PoolClient, usable: () => boolean, fail: (error: unknown) => void) => Promise<T>
type CleanupFailure = { phase: 'rollback' | 'release'; cause: unknown }

export type PostgresOutcome<T> = (
  | { status: 'committed'; value: T }
  | { status: 'not_started' | 'rolled_back' | 'unknown'; cause: unknown }
) & { cleanup: readonly CleanupFailure[] }

export async function checkout<T>(pool: Pool, work: Work<T>): Promise<PostgresOutcome<T>> {
  let client: PoolClient
  try {
    client = await pool.connect()
  } catch (cause) {
    return { status: 'not_started', cause, cleanup: [] }
  }
  const cleanup: CleanupFailure[] = []
  let state: 'starting' | 'active' | 'closing' | 'committed' | 'rolled_back' = 'starting'
  let broken = false
  let failure: { cause: unknown } | undefined
  function fail(cause: unknown) {
    failure ??= { cause }
  }
  function checkFailure() {
    if (failure) throw failure.cause
  }
  function disconnected(error: Error) {
    fail(error)
    broken = true
  }
  client.on('error', disconnected)
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    state = 'active'
    checkFailure()
    const value = await work(client, () => state === 'active' && !failure, fail)
    checkFailure()
    // Once COMMIT is submitted a lost response must never trigger ROLLBACK or reuse.
    state = 'closing'
    const end = await client.query('COMMIT')
    if (end.command === 'ROLLBACK') state = 'rolled_back'
    if (end.command !== 'COMMIT') throw new ReservationError('transaction_lost', 503)
    state = 'committed'
    return { status: 'committed', value, cleanup }
  } catch (cause) {
    const primary = failure ? failure.cause : cause
    if (state === 'active' && !broken) {
      state = 'closing'
      try {
        const end = await client.query('ROLLBACK')
        if (end.command !== 'ROLLBACK') throw new ReservationError('transaction_lost', 503)
        state = 'rolled_back'
      } catch (cause) {
        cleanup.push({ phase: 'rollback', cause })
      }
    }
    const status = state === 'starting' ? 'not_started' : state === 'rolled_back' ? 'rolled_back' : 'unknown'
    return { status, cause: primary, cleanup }
  } finally {
    client.removeListener('error', disconnected)
    try {
      client.release(broken || (state !== 'committed' && state !== 'rolled_back'))
    } catch (cause) {
      cleanup.push({ phase: 'release', cause })
    }
  }
}
