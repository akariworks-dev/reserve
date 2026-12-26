import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg'
import { bindStorageMethods, ReservationError, type Storage } from '@akariworks/reserve/storage'
export type { PostgresOutcome } from './checkout.js'
import { checkout, type CheckoutTiming, type PostgresOutcome } from './checkout.js'
import { openWriter, type CreationOptions } from './queries.js'
import { reader, type SeriesReader } from './reader.js'
import { lockedQueueHeads, type QueueRef } from './outbox.js'
import { scoped, guard } from './session.js'

export { installPostgres } from './schema.js'

export type PostgresObserver = (event: { status: PostgresOutcome<unknown>['status'] }) => void

// A host can include its own SQL in the same checkout. Any failed engine
// command marks the transaction for rollback, even if the host caught it.
export async function withPostgresTransaction<T>(pool: Pool, work: (context: {
  client: PoolClient
  storage(scope: string): SeriesReader & Storage
}) => Promise<T>, onTransaction?: PostgresObserver): Promise<T> {
  return requirePostgresCommit(await run(pool, (client, { storage }) => work({ client, storage }), onTransaction))
}

// For adapters exposing a throwing API. A lost commit response still requires
// replay with the original command key, even though this helper throws.
export function requirePostgresCommit<T>(result: PostgresOutcome<T>): T {
  if (result.cleanup.some(error => error.phase === 'release')) {
    process.emitWarning('Reserve PostgreSQL client release failed', { code: 'RESERVE_RELEASE_FAILED' })
  }
  if (result.status !== 'committed') throw result.cause
  return result.value
}

export interface PostgresScope {
  query<Row extends QueryResultRow = QueryResultRow>(sql: string, values?: unknown[]): Promise<QueryResult<Row>>
  storage(scope: string): SeriesReader & Storage
}

// Batch writers must use the same live checkout for the subsequent inserts.
export function readLockedQueueHeads(client: PostgresScope, scope: string, queues: readonly QueueRef[]) {
  return lockedQueueHeads(scoped(client, scope), queues)
}

export function withPostgresScope<T>(
  pool: Pool,
  work: (scope: PostgresScope) => Promise<T>,
  onTransaction?: PostgresObserver,
): Promise<PostgresOutcome<T>> {
  return run(pool, (_, scope) => work(scope), onTransaction)
}

type NativeOptions = {
  prepared?: boolean
  onCheckout?: (sample: CheckoutTiming) => void
}

// Only the adapter's own SQL is eligible. A name identifies the same text on
// every connection. node-postgres prepares it on first use in each session.
const names = new Map<string, string>()
function preparedSession(client: PoolClient): Pick<PostgresScope, 'query'> {
  return {
    query<Row extends QueryResultRow>(text: string, values?: unknown[]) {
      let name = names.get(text)
      if (!name) {
        name = 'reserve_' + crypto.randomUUID()
        names.set(text, name)
      }
      return client.query<Row>({ name, text, values })
    },
  }
}

// Report only after release. Neither synchronous throws nor rejected
// observer promises may replace the transaction outcome.
function notify<T>(observer: (sample: T) => void, sample: T) {
  try {
    void Promise.resolve(observer(sample)).catch(() => {})
  } catch {
    // Diagnostic callbacks are best effort.
  }
}

async function run<T>(pool: Pool, work: (client: PoolClient, scope: PostgresScope) => Promise<T>,
  onTransaction?: PostgresObserver, native?: NativeOptions, creation?: CreationOptions) {
  const timing: CheckoutTiming | undefined = native?.onCheckout
    ? { waitMs: 0, acquired: false, heldMs: null, commitMs: null } : undefined
  const outcome = await checkout(pool, async (client, connected, fail) => {
    let open = true
    let writers = 0
    const pending = new Set<Promise<unknown>>()
    const usable = () => open && connected()
    const checked = guard(usable, pending, fail)
    const query = checked(function query<Row extends QueryResultRow>(sql: string, values?: unknown[]) {
      // Only the Promise overload has a lifetime we can track.
      if (typeof sql !== 'string' || (values !== undefined && !Array.isArray(values)))
        throw new TypeError('Expected SQL text and optional parameter array')
      return client.query<Row>(sql, values)
    })
    try {
      return await work(client, {
        query,
        storage(scope) {
          const query = scoped(native?.prepared ? preparedSession(client) : client, scope)
          return {
            joined: true,
            ...bindStorageMethods(reader(query), checked),
            async transaction(run) {
              if (!usable()) throw new ReservationError('transaction_lost', 503)
              const writer = openWriter(query, usable, pending, fail, creation)
              writers++
              try {
                const result = await run(writer.tx)
                writer.check()
                return result
              } catch (error) {
                // A callback can reject with any JS value, including null.
                fail(error)
                throw error
              } finally {
                const draining = writer.close()
                if (draining) await draining
                writers--
              }
            },
          }
        },
      })
    } catch (cause) {
      fail(cause)
      throw cause
    } finally {
      open = false
      // A host returning while a joined callback is suspended can otherwise
      // commit a claim or receipt before its event and deliveries are written.
      if (writers || pending.size) fail(new ReservationError('transaction_lost', 503))
      // Drain issued operations, never an arbitrary host callback suspended between queries.
      if (pending.size) await Promise.allSettled(pending)
    }
  }, timing)
  if (timing && native?.onCheckout) notify(native.onCheckout, timing)
  if (onTransaction) notify(onTransaction, { status: outcome.status })
  return outcome
}

// Resolve standalone creation capabilities once. Joined transactions never
// receive this configuration, even when they share the same pool.
function creationOptions(options: Partial<CreationOptions>): CreationOptions | undefined {
  const { locking = 'resource', combineWrites = true, combineReads = false } = options
  if (typeof combineReads !== 'boolean' || typeof combineWrites !== 'boolean')
    throw new TypeError('Expected boolean PostgreSQL write options')
  if (locking !== 'resource' && locking !== 'resource-day' && locking !== 'resource-time')
    throw new TypeError('Invalid locking mode')
  if (locking === 'resource' && !combineWrites && !combineReads) return
  return { locking, combineWrites, combineReads }
}

export function createPostgresStorage(pool: Pool, options: NativeOptions & {
  scope: string
  locking?: 'resource' | 'resource-day' | 'resource-time'
  combineReads?: boolean
  combineWrites?: boolean
  onTransaction?: PostgresObserver
}): Storage {
  const { scope, onTransaction, prepared, onCheckout } = options
  const creation = creationOptions(options)
  if (prepared !== undefined && typeof prepared !== 'boolean')
    throw new TypeError('Expected boolean PostgreSQL write options')
  if (onCheckout !== undefined && typeof onCheckout !== 'function') throw new TypeError('Invalid checkout observer')
  const native = { prepared, onCheckout }
  const store: Storage = {
    ...bindStorageMethods(reader(scoped(pool, scope))),
    transaction: async work => requirePostgresCommit(
      await run(pool, (_, tx) => tx.storage(scope).transaction(work), onTransaction, native),
    ),
  }
  if (creation) {
    // A decorator that overrides transaction must never be bypassed.
    const original = store.transaction
    const singleCreate: NonNullable<Storage['singleCreate']> = async function (this: Storage, work) {
      if (this !== store || this.transaction !== original) return this.transaction(work)
      return requirePostgresCommit(await run(pool, (_, tx) => tx.storage(scope).transaction(work), onTransaction, native, creation))
    }
    Object.defineProperty(store, 'singleCreate', { value: singleCreate })
  }
  return store
}
