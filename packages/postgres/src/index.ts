import type { Pool, PoolClient, QueryResultRow } from 'pg'
import type {
  Busy, Catalog, Claim, CommandRecord, DeadLetter, DeliveryJob, DeliveryState,
  LockedCatalog, Reader, ReservationEvent, Storage, Transaction,
} from '@akariworks/reserve/storage'
import { ReservationError } from '@akariworks/reserve/storage'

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

type Query = ReturnType<typeof scoped>
type Body<T> = { body: T }
type CatalogRow = {
  [K in keyof Catalog]: { kind: K; ref: string; body: Catalog[K][number] }
}[keyof Catalog]

// Series moves exclude all still-pending visits in one scoped read.
type SeriesReader = {
  busy(ids: string[], from: number, to: number, now: number, exclude: Set<string>): Promise<Busy[]>
}

function reader(query: Query): SeriesReader & Reader {
  async function catalog<K extends keyof Catalog>(kind: K, ids: string[]) {
    const { rows } = await query<{ ref: string; body: Catalog[K][number] }>('SELECT ref, body FROM reserve_core.catalog WHERE scope=$1 AND kind=$2 AND ref=ANY($3)',
      kind, ids)
    return new Map(rows.map(row => [row.ref, row.body]))
  }
  return {
    resources: ids => catalog('resources', ids),
    services: ids => catalog('services', ids),
    async ownerClaims(actor, now) {
      // Filter past allocations before transferring a patient's history.
      // The engine rechecks expiry and the unbuffered end at decision time.
      const result = await query<Body<Claim>>(`SELECT c.body FROM reserve_core.claims c
        WHERE c.scope=$1 AND c.body->>'actor'=$2 AND EXISTS (
          SELECT 1 FROM reserve_core.allocations a
          WHERE a.scope=c.scope AND a.claim=c.ref AND a.high>$3 AND (a.expires IS NULL OR a.expires>$3)
        )`, actor, now)
      return result.rows.map(row => row.body)
    },
    async claim(id) {
      return (await query<Body<Claim>>('SELECT body FROM reserve_core.claims WHERE scope=$1 AND ref=$2', id)).rows[0]?.body
    },
    async busy(ids, from, to, now, exclude?: string | Set<string>) {
      const multiple = exclude instanceof Set
      const { rows } = await query<{ resource: string; low: string; high: string; units: string; expires: string | null }>(`SELECT resource, low, high, units, expires FROM reserve_core.allocations
        WHERE scope=$1 AND resource=ANY($2) AND high>$3 AND low<$4
        AND (expires IS NULL OR expires>$5) AND claim ${multiple ? '<> ALL($6::text[])' : 'IS DISTINCT FROM $6'}`,
      ids, from, to, now, multiple ? [...exclude] : exclude)
      return rows.map(row => ({
        resource: row.resource, blockedStart: Number(row.low), blockedEnd: Number(row.high),
        units: Number(row.units), expiresAt: row.expires === null ? null : Number(row.expires),
      }))
    },
  }
}

function writer(query: Query): Transaction {
  const tx: Transaction = {
    ...reader(query),
    async lockKey(kind, key) {
      await query(`SELECT pg_advisory_xact_lock(hashtextextended(
        json_build_array('reserve_core.keys', $1::text, $2::text, $3::text)::text, 0))`, kind, key)
    },
    async queueHead(consumer, claimId) {
      const { rows } = await query<{ job: DeliveryJob }>(`SELECT body->'job' AS job FROM reserve_core.deliveries
        WHERE scope=$1 AND body ? 'job' AND body->'job'->>'consumer'=$2 AND body->'job'->>'claimId'=$3
        ORDER BY (body->'job'->>'revision')::bigint LIMIT 1`, consumer, claimId)
      return rows[0]?.job
    },
    async dueDeliveries(names, now, limit) {
      const { rows } = await query<{ job: DeliveryJob }>(`SELECT body->'job' AS job FROM reserve_core.deliveries
        WHERE scope=$1 AND body ? 'job' AND body->'job'->>'consumer'=ANY($2)
          AND (body->'job'->>'dueAt')::bigint <= $3
        ORDER BY (body->'job'->>'dueAt')::bigint, key LIMIT $4`, names, now, limit)
      return rows.map(row => row.job)
    },
    async deadLetters(consumer,limit) {
      const {rows}=await query<{ letter: DeadLetter }>(`SELECT body->'job'->'dead' AS letter FROM reserve_core.deliveries
        WHERE scope=$1 AND body ? 'job' AND body->'job'->>'consumer'=$2 AND body->>'status'='dead'
        ORDER BY (body->'job'->'dead'->>'stoppedAt')::bigint, key LIMIT $3`, consumer,limit)
      return rows.map(row=>row.letter)
    },
    async outboxStats(consumer, now) {
      const { rows: [row] } = await query<{
        pending: string; blocked: string; dead: string; first_failure: string | null
        due: string; leased: string; retrying: string; earliest: string | null
      }>(`SELECT count(*) AS pending,
        count(*) FILTER (WHERE deadline IS NULL AND status <> 'dead') AS blocked,
        count(*) FILTER (WHERE status='dead') AS dead, min(failed) AS first_failure,
        count(*) FILTER (WHERE deadline <= $3) AS due,
        count(*) FILTER (WHERE status='leased' AND deadline > $3) AS leased,
        count(*) FILTER (WHERE status='retry') AS retrying, min(deadline) AS earliest
        FROM (SELECT body->>'status' AS status, (body->'job'->>'firstFailedAt')::bigint AS failed, (body->'job'->>'dueAt')::bigint AS deadline
          FROM reserve_core.deliveries
          WHERE scope=$1 AND body ? 'job' AND body->'job'->>'consumer'=$2) AS jobs`, consumer, now)
      return {
        dead: Number(row.dead), firstFailedAt: row.first_failure===null ? null : Number(row.first_failure),
        pending: Number(row.pending), blocked: Number(row.blocked), due: Number(row.due),
        leased: Number(row.leased), retrying: Number(row.retrying),
        earliestDueAt: row.earliest === null ? null : Number(row.earliest),
      }
    },
    async event(id) {
      return (await query<Body<ReservationEvent>>('SELECT body FROM reserve_core.events WHERE scope=$1 AND event_id=$2', id)).rows[0]?.body
    },
    async delivery(key) {
      return (await query<Body<DeliveryState>>('SELECT body FROM reserve_core.deliveries WHERE scope=$1 AND key=$2', key)).rows[0]?.body
    },
    async setDelivery(key, state) {
      await query(`INSERT INTO reserve_core.deliveries VALUES ($1,$2,$3)
        ON CONFLICT (scope,key) DO UPDATE SET body=EXCLUDED.body`, key, state)
    },
    async lockCommand(principal, key) {
      await query(`SELECT pg_advisory_xact_lock(hashtextextended(
        json_build_array('reserve_core.commands', $1::text, $2::text, $3::text)::text, 0))`, principal, key)
    },
    async lock(resources, services, editing = false) {
      if (!editing && resources.length && services.length) {
        // The count dependency forces every resource lock before the first
        // service lock, regardless of the order in which UNION ALL is read.
        // Occupancy needs its own READ COMMITTED snapshot after any wait.
        const { rows } = await query<CatalogRow>(`WITH locked_resources AS (
            SELECT kind, ref, body FROM reserve_core.catalog
            WHERE scope=$1 AND kind='resources' AND ref=ANY($2::text[])
            ORDER BY ref FOR UPDATE
          ), locked_services AS (
            SELECT kind, ref, body FROM reserve_core.catalog
            WHERE scope=$1 AND kind='services' AND ref=ANY($3::text[])
              AND (SELECT count(*) FROM locked_resources)=cardinality($2)
            ORDER BY ref FOR SHARE
          )
          SELECT * FROM locked_resources UNION ALL SELECT * FROM locked_services`,
          resources, services)
        if (rows.length !== resources.length + services.length)
          throw new ReservationError('unknown_resource_or_service', 404)
        const catalog: LockedCatalog = { resources: new Map(), services: new Map() }
        for (const { kind, ref, body } of rows) {
          if (kind === 'resources') catalog.resources.set(ref, body)
          else catalog.services.set(ref, body)
        }
        return catalog
      }
      for (const [kind, ids] of [['resources', resources], ['services', services]] as const) {
        if (!ids.length) continue
        const mode = editing || kind === 'resources' ? 'UPDATE' : 'SHARE'
        const result = await query(`SELECT ref FROM reserve_core.catalog
          WHERE scope=$1 AND kind=$2 AND ref=ANY($3) ORDER BY ref FOR ${mode}`, kind, ids)
        if (result.rowCount !== ids.length) throw new ReservationError('unknown_resource_or_service', 404)
      }
    },
    async insertCatalog(kind, row) {
      const result = await query('INSERT INTO reserve_core.catalog VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        kind, row.id, row)
      if (!result.rowCount) throw new ReservationError('catalog_changed', 409)
    },
    async updateCatalog(kind, row) {
      const result = await query('UPDATE reserve_core.catalog SET body=$4 WHERE scope=$1 AND kind=$2 AND ref=$3',
        kind, row.id, row)
      if (!result.rowCount) throw new ReservationError('catalog_changed', 409)
    },
    async replaceSchedules(id, schedules, revision) {
      const result = await query(`UPDATE reserve_core.catalog
        SET body=body || jsonb_build_object('schedules', $3::jsonb, 'scheduleRevision', $4::bigint + 1)
        WHERE scope=$1 AND kind='resources' AND ref=$2 AND coalesce((body->>'scheduleRevision')::bigint,0)=$4`,
      id, JSON.stringify(schedules), revision)
      if (!result.rowCount) throw new ReservationError('stale_schedule', 409)
      return revision + 1
    },
    async command(principal, key) {
      return (await query<Body<CommandRecord>>('SELECT body FROM reserve_core.commands WHERE scope=$1 AND principal=$2 AND key=$3',
        principal, key)).rows[0]?.body
    },
    async record(principal, key, row) {
      await query('INSERT INTO reserve_core.commands VALUES ($1,$2,$3,$4)', principal, key, row)
    },
    async save(claim) {
      // Both allocation changes depend on RETURNING. A stale revision yields
      // no saved row, so it cannot clear or replace another writer's allocation.
      // Data-modifying CTEs share a snapshot: DELETE sees only the old lines.
      const insert = claim.revision === 1
      const save = insert
        ? 'INSERT INTO reserve_core.claims (scope, ref, revision, body) VALUES ($1,$2,$3,$4)'
        : `UPDATE reserve_core.claims SET revision=$3, body=$4
           WHERE scope=$1 AND ref=$2 AND revision=$3::bigint - 1`
      const remove = insert ? '' : `removed AS (
        DELETE FROM reserve_core.allocations a USING saved s
        WHERE a.scope=s.scope AND a.claim=s.ref
      ),`
      const result = await query(`WITH saved AS (
          ${save} RETURNING scope, ref, body
        ), ${remove} allocated AS (
          INSERT INTO reserve_core.allocations (scope, claim, resource, low, high, units, expires)
          SELECT s.scope, s.ref, line.resource, line."blockedStart", line."blockedEnd", line.units,
            (s.body->>'expiresAt')::bigint
          FROM saved s CROSS JOIN LATERAL jsonb_to_recordset(s.body->'lines')
            AS line(resource text, "blockedStart" bigint, "blockedEnd" bigint, units bigint)
          WHERE s.body->>'status' NOT IN ('cancelled', 'released')
        )
        SELECT 1 FROM saved`, claim.id, claim.revision, claim)
      if (!result.rowCount) throw new ReservationError('stale_revision', 409)
    },
    async enqueue(event) {
      await query('INSERT INTO reserve_core.events VALUES ($1,$2,$3,$4,$5)',
        event.eventId, event.id, event.revision, event)
    },
  }
  // Only the original writer opts in. A spread wrapper may override setDelivery
  // (notably the series journal) and must retain the per-row path.
  const appendDeliveries: NonNullable<Transaction['appendDeliveries']> = async (claimId, queues, build) => {
    // Preserve the engine's lock order and the exact single-consumer lock namespace.
    await query(`SELECT pg_advisory_xact_lock(hashtextextended(
      json_build_array('reserve_core.keys', $1::text, 'outbox'::text, q.key)::text, 0))
      FROM unnest($2::text[]) WITH ORDINALITY AS q(key, n) ORDER BY q.n`,
    queues.map(q => q.lockKey))
    // READ COMMITTED must see acknowledgments that committed while we waited.
    const { rows } = await query<{ consumer: string; head: DeliveryJob | null }>(`SELECT q.consumer, (
        SELECT body->'job' FROM reserve_core.deliveries
        WHERE scope=$1 AND body ? 'job' AND body->'job'->>'consumer'=q.consumer
          AND body->'job'->>'claimId'=$2
        ORDER BY (body->'job'->>'revision')::bigint LIMIT 1
      ) AS head FROM unnest($3::text[]) WITH ORDINALITY AS q(consumer, n) ORDER BY q.n`,
    claimId, queues.map(q => q.consumer))
    const entries = rows.map(({ consumer, head }) => build(consumer, head ?? undefined))
    await query(`INSERT INTO reserve_core.deliveries (scope, key, body)
      SELECT $1, key, body FROM jsonb_to_recordset($2::jsonb) AS d(key text, body jsonb)
      ON CONFLICT (scope, key) DO UPDATE SET body=EXCLUDED.body`, JSON.stringify(entries))
  }
  // Keep the lock in a separate statement. The poll may have waited for a
  // competing worker to acknowledge or defer this job.
  const deliveryWithEvent: NonNullable<Transaction['deliveryWithEvent']> = async (key, eventId) => {
    const { rows: [row] } = await query<{ state: DeliveryState | null; event: ReservationEvent | null }>(`
      SELECT (SELECT body FROM reserve_core.deliveries WHERE scope=$1 AND key=$2) AS state,
             (SELECT body FROM reserve_core.events WHERE scope=$1 AND event_id=$3) AS event`, key, eventId)
    return { state: row.state ?? undefined, event: row.event ?? undefined }
  }
  return Object.defineProperties(tx, {
    appendDeliveries: { value: appendDeliveries },
    deliveryWithEvent: { value: deliveryWithEvent },
  })
}

function scoped(db: Pool | PoolClient, scope: string, active?: () => boolean) {
  if (typeof scope !== 'string' || !scope.length || scope.length > 128) throw new TypeError('Invalid scope')
  return async <Row extends QueryResultRow = never>(sql: string, ...args: unknown[]) => {
    if (active && !active()) throw new ReservationError('transaction_lost', 503)
    return db.query<Row>(sql, [scope, ...args])
  }
}

// A host can include its own SQL in the same checkout. Any failed engine
// command marks the transaction for rollback, even if the host caught it.
export async function withPostgresTransaction<T>(pool: Pool, work: (context: {
  client: PoolClient
  storage(scope: string): SeriesReader & Storage
}) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  let active = false
  let pending = 0
  let discard = false
  let failure: { error: unknown } | undefined
  function checkFailure() {
    if (failure) throw failure.error
  }
  // pg forwards errors on idle pooled connections to the pool. While checked
  // out, the client can also emit an error between two awaited statements.
  function disconnected(error: Error) {
    failure ??= { error }
    discard = true
  }
  client.on('error', disconnected)
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    checkFailure()
    active = true
    const usable = () => active && !failure
    const result = await work({
      client,
      storage(scope) {
        const query = scoped(client, scope, usable)
        return {
          joined: true,
          ...reader(query),
          async transaction(run) {
            if (!usable()) throw new ReservationError('transaction_lost', 503)
            pending++
            try {
              return await run(writer(query))
            } catch (error) {
              // A callback can reject with any JS value, including null.
              failure ??= { error }
              throw error
            } finally {
              pending--
            }
          },
        }
      },
    })
    checkFailure()
    // A host returning while a joined callback is suspended can otherwise
    // commit a claim or receipt before its event and deliveries are written.
    if (pending) throw new ReservationError('transaction_lost', 503)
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

export function createPostgresStorage(pool: Pool, options: { scope: string }): Storage {
  const { scope } = options
  return {
    ...reader(scoped(pool, scope)),
    transaction: run => withPostgresTransaction(pool, ({ storage }) => storage(scope).transaction(run)),
  }
}
