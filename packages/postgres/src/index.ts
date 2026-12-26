import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg'
import { ReservationError, type Storage } from '@akariworks/reserve/storage'
export type { PostgresOutcome } from './checkout.js'
import { checkout, type PostgresOutcome } from './checkout.js'
import { joinedReader, openWriter } from './queries.js'
import { reader, type SeriesReader } from './reader.js'
import { scoped, track } from './session.js'

// Run explicitly during provisioning. These tables are independent of Payload.
export async function installPostgres(pool: Pool | PoolClient): Promise<void> {
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS reserve_core;
    CREATE TABLE IF NOT EXISTS reserve_core.catalog (
      scope text NOT NULL, kind text NOT NULL, ref text NOT NULL, body jsonb NOT NULL,
      PRIMARY KEY (scope, kind, ref)
    );
    CREATE TABLE IF NOT EXISTS reserve_core.claims (
      scope text NOT NULL, ref text NOT NULL, revision bigint NOT NULL, body jsonb NOT NULL,
      PRIMARY KEY (scope, ref)
    );
    CREATE INDEX IF NOT EXISTS claims_owner ON reserve_core.claims (scope, (body->>'actor'));
    CREATE TABLE IF NOT EXISTS reserve_core.deliveries (
      scope text NOT NULL, key text NOT NULL, body jsonb NOT NULL,
      PRIMARY KEY (scope, key)
    );
    CREATE INDEX IF NOT EXISTS deliveries_head ON reserve_core.deliveries (
      scope, (body->'job'->>'consumer'), (body->'job'->>'claimId'), ((body->'job'->>'revision')::bigint)
    ) WHERE body ? 'job';
    -- Blocked and dead jobs stay in deliveries_head until promoted or resumed.
    CREATE INDEX IF NOT EXISTS deliveries_due ON reserve_core.deliveries (
      scope, ((body->'job'->>'dueAt')::bigint), key
    ) WHERE body ? 'job' AND (body->'job'->>'dueAt')::bigint IS NOT NULL;
    CREATE TABLE IF NOT EXISTS reserve_core.allocations (
      scope text NOT NULL, claim text NOT NULL, resource text NOT NULL, low bigint NOT NULL,
      high bigint NOT NULL, units bigint NOT NULL, expires bigint,
      CHECK (low < high AND units > 0),
      FOREIGN KEY (scope, claim) REFERENCES reserve_core.claims (scope, ref)
    );
    CREATE INDEX IF NOT EXISTS allocations_busy ON reserve_core.allocations (scope, resource, high, low);
    CREATE INDEX IF NOT EXISTS allocations_claim ON reserve_core.allocations (scope, claim);
    CREATE TABLE IF NOT EXISTS reserve_core.commands (
      scope text NOT NULL, principal text NOT NULL, key text NOT NULL, body jsonb NOT NULL,
      PRIMARY KEY (scope, principal, key)
    );
    CREATE TABLE IF NOT EXISTS reserve_core.events (
      scope text NOT NULL, event_id text NOT NULL, claim text NOT NULL, revision bigint NOT NULL,
      body jsonb NOT NULL, PRIMARY KEY (scope, event_id), UNIQUE (scope, claim, revision)
    );
  `)
}

// A host can include its own SQL in the same checkout. Any failed engine
// command marks the transaction for rollback, even if the host caught it.
export async function withPostgresTransaction<T>(pool: Pool, work: (context: {
  client: PoolClient
  storage(scope: string): SeriesReader & Storage
}) => Promise<T>): Promise<T> {
  return requirePostgresCommit(await run(pool, (client, { storage }) => work({ client, storage })))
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

export function withPostgresScope<T>(
  pool: Pool,
  work: (scope: PostgresScope) => Promise<T>,
): Promise<PostgresOutcome<T>> {
  return run(pool, (_, scope) => work(scope))
}

function run<T>(pool: Pool, work: (client: PoolClient, scope: PostgresScope) => Promise<T>, singleCreate = false) {
  return checkout(pool, async (client, connected, fail) => {
    let open = true
    let writers = 0
    const pending = new Set<Promise<unknown>>()
    const usable = () => open && connected()
    try {
      return await work(client, {
        query<Row extends QueryResultRow>(sql: string, values?: unknown[]) {
          if (!usable()) return Promise.reject(new ReservationError('transaction_lost', 503))
          // Only the Promise overload has a lifetime we can track.
          try {
            if (typeof sql !== 'string' || (values !== undefined && !Array.isArray(values)))
              throw new TypeError('Expected SQL text and optional parameter array')
            return track(client.query<Row>(sql, values), pending, undefined, fail)
          } catch (cause) {
            fail(cause)
            return Promise.reject(cause)
          }
        },
        storage(scope) {
          const query = scoped(client, scope)
          return {
            joined: true,
            ...joinedReader(query, usable, pending),
            async transaction(run) {
              if (!usable()) throw new ReservationError('transaction_lost', 503)
              const writer = openWriter(query, usable, pending, singleCreate)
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
      // Drain issued SQL, never an arbitrary host callback suspended between queries.
      if (pending.size) await Promise.allSettled(pending)
    }
  })
}

export function createPostgresStorage(pool: Pool, options: {
  scope: string
  locking?: 'resource' | 'resource-day'
}): Storage {
  const { scope, locking = 'resource' } = options
  if (locking !== 'resource' && locking !== 'resource-day') throw new TypeError('Invalid locking mode')
  const store: Storage = {
    ...reader(scoped(pool, scope)),
    transaction: work => withPostgresTransaction(pool, ({ storage }) => storage(scope).transaction(work)),
  }
  if (locking === 'resource-day') {
    // A decorator that overrides transaction must never be bypassed.
    const original = store.transaction
    const singleCreate: NonNullable<Storage['singleCreate']> = async function (this: Storage, work) {
      if (this !== store || this.transaction !== original) return this.transaction(work)
      return requirePostgresCommit(await run(pool, (_, tx) => tx.storage(scope).transaction(work), true))
    }
    Object.defineProperty(store, 'singleCreate', { value: singleCreate })
  }
  return store
}
