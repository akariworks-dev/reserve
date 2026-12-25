import type { Pool, PoolClient, QueryResultRow } from 'pg'
import type {
  Busy, Catalog, Claim, CommandRecord, CreationLine, CreationLock, DeadLetter, DeliveryJob, DeliveryState,
  LockedCatalog, Reader, ClaimState, ReservationEvent, Transaction,
} from '@akariworks/reserve/storage'
import { indexesCapacity, ReservationError } from '@akariworks/reserve/storage'

type Query = ReturnType<typeof scoped>
type Body<T> = { body: T }
type CatalogRow = {
  [K in keyof Catalog]: { kind: K; ref: string; body: Catalog[K][number] }
}[keyof Catalog]

// Series moves exclude all still-pending visits in one scoped read.
type SeriesReader = {
  busy(ids: string[], from: number, to: number, now: number, exclude: Set<string>): Promise<Busy[]>
}

export type { SeriesReader }

// Allocation bounds include buffers. Recheck visit ends and expiry in the engine.
const ownerFilter = `FROM reserve_core.claims c
  WHERE c.scope=$1 AND c.body->>'actor'=$2 AND EXISTS (
    SELECT 1 FROM reserve_core.allocations a
    WHERE a.scope=c.scope AND a.claim=c.ref AND a.high>$3 AND (a.expires IS NULL OR a.expires>$3)
  )`

export function reader(query: Query): SeriesReader & Reader {
  async function catalog<K extends keyof Catalog>(kind: K, ids: string[]) {
    const { rows } = await query<{ ref: string; body: Catalog[K][number] }>('SELECT ref, body FROM reserve_core.catalog WHERE scope=$1 AND kind=$2 AND ref=ANY($3)',
      kind, ids)
    return new Map(rows.map(row => [row.ref, row.body]))
  }
  async function ownerClaims(actor: string, now: number) {
    const result = await query<Body<Claim>>(`SELECT c.body ${ownerFilter}`, actor, now)
    return result.rows.map(row => row.body)
  }
  return {
    resources: ids => catalog('resources', ids),
    services: ids => catalog('services', ids),
    ownerClaims,
    async ownerActivity(actor, now) {
      // A decorator may overlay extra visits or further restrict the owner.
      if (this?.ownerClaims && this.ownerClaims !== ownerClaims) return this.ownerClaims(actor, now)
      const { rows } = await query<ClaimState & { id: string; ends: string[] }>(`
        SELECT c.body->>'id' AS id, c.body->>'status' AS status, c.body->'expiresAt' AS "expiresAt",
          jsonb_path_query_array(c.body, '$.lines[*].endTime') AS ends
        ${ownerFilter}`, actor, now)
      return rows.map(({ ends, ...claim }) => ({ ...claim, lines: ends.map(endTime => ({ endTime })) }))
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

type Pending = Set<Promise<unknown>>

export function track<R>(operation: Promise<R>, pending: Pending, host?: Pending, fail?: (cause: unknown) => void) {
  pending.add(operation)
  host?.add(operation)
  const done = () => {
    pending.delete(operation)
    host?.delete(operation)
  }
  operation.then(done, cause => {
    fail?.(cause)
    done()
  })
  return operation
}

function guarded(query: Query, active: () => boolean, pending: Pending, host?: Pending) {
  function check() {
    if (!active()) throw new ReservationError('transaction_lost', 503)
  }
  const watch = <R>(operation: Promise<R>) => track(operation, pending, host)
  const checked: Query = <Row extends QueryResultRow = never>(sql: string, ...args: unknown[]) => {
    check()
    return watch(query<Row>(sql, ...args))
  }
  return { query: checked, check, watch }
}

export function joinedReader(query: Query, active: () => boolean, pending: Pending) {
  return reader(guarded(query, active, pending).query)
}

export function openWriter(query: Query, active: () => boolean, host?: Pending, singleCreate = false) {
  let closed = false
  const pending: Pending = new Set()
  return {
    tx: writer(guarded(query, () => !closed && active(), pending, host), singleCreate),
    check() {
      if (pending.size) throw new ReservationError('transaction_lost', 503)
    },
    close() {
      closed = true
      if (pending.size) return Promise.allSettled(pending)
    },
  }
}

// Fixed UTC buckets, independent of the appointment's display timezone.
// A missing plan or an excessive number of locks selects the full row path.
export function dayKeys(lines: readonly CreationLine[]) {
  if (!lines?.length) return
  const keys = new Set<string>()
  for (const { resource, blockedStart: low, blockedEnd: high } of lines) {
    if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high) || low >= high) return
    const last = Math.floor((high - 1) / 86_400_000)
    for (let day = Math.floor(low / 86_400_000); day <= last; day++) {
      keys.add(JSON.stringify([resource, day]))
      if (keys.size > 64) return
    }
  }
  return [...keys].sort()
}

// Depend on all service locks before taking day locks. The count in the final
// SELECT forces every key to be acquired before returning the locked catalog.
const dayGate = `, locked_days AS MATERIALIZED (
  SELECT pg_advisory_xact_lock(hashtextextended(
    json_build_array('reserve_core.resource_days', $1::text, k)::text, 0))
  FROM unnest($4::text[]) WITH ORDINALITY AS d(k,n)
  WHERE (SELECT count(*) FROM locked_services) = cardinality($3)
  ORDER BY n
) SELECT * FROM locked_resources WHERE (SELECT count(*) FROM locked_days) = cardinality($4)`

function writer({ query, check, watch }: ReturnType<typeof guarded>, singleCreate: boolean): Transaction {
  let acquired = false
  async function lock(resources: string[], services: string[], editing = false, days?: string[]) {
    if (!resources.length && !services.length) return check()
    // Never upgrade a shared resource lock inside a single-command checkout.
    if (singleCreate && acquired) throw new ReservationError('transaction_lost', 503)
    acquired = true
    if (!editing && resources.length && services.length) {
      // The count dependency forces every resource lock before the first
      // service lock, regardless of the order in which UNION ALL is read.
      // Occupancy needs its own READ COMMITTED snapshot after any wait.
      const { rows } = await query<CatalogRow>(`WITH locked_resources AS (
          SELECT kind, ref, body FROM reserve_core.catalog
          WHERE scope=$1 AND kind='resources' AND ref=ANY($2::text[])
          ORDER BY ref FOR ${days ? 'SHARE' : 'UPDATE'}
        ), locked_services AS (
          SELECT kind, ref, body FROM reserve_core.catalog
          WHERE scope=$1 AND kind='services' AND ref=ANY($3::text[])
            AND (SELECT count(*) FROM locked_resources)=cardinality($2)
          ORDER BY ref FOR SHARE
        )
        ${days ? dayGate : 'SELECT * FROM locked_resources'} UNION ALL SELECT * FROM locked_services`,
        resources, services, ...(days ? [days] : []))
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
  }
  const lockCreation: CreationLock = lines => {
    return lock([...new Set(lines.map(l => l.resource))], [...new Set(lines.map(l => l.service))], false, dayKeys(lines))
  }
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
    lock: (resources, services, editing) => lock(resources, services, editing),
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
          WHERE $5::boolean
        )
        SELECT 1 FROM saved`, claim.id, claim.revision, claim, indexesCapacity(claim))
      if (!result.rowCount) throw new ReservationError('stale_revision', 409)
    },
    async enqueue(event) {
      await query('INSERT INTO reserve_core.events VALUES ($1,$2,$3,$4,$5)',
        event.eventId, event.id, event.revision, event)
    },
  }
  // Only the original writer opts in. A spread wrapper may override setDelivery
  // and must retain the per-row path.
  const appendDeliveries: NonNullable<Transaction['appendDeliveries']> = async (claimId, queues, build) => {
    // Keep the direct queries for ordinary single-consumer writes.
    if (queues.length === 1) {
      const [{ consumer, lockKey }] = queues
      await tx.lockKey('outbox', lockKey)
      const { key, body } = build(consumer, await tx.queueHead(consumer, claimId))
      return tx.setDelivery(key, body)
    }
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
  if (singleCreate) Object.defineProperty(tx, 'lockCreation', { value: lockCreation })
  return Object.defineProperties(tx, {
    // Cover the gaps between the lock, head read and insert as well as each query.
    appendDeliveries: { value: (...args: Parameters<typeof appendDeliveries>) => watch(appendDeliveries(...args)) },
    deliveryWithEvent: { value: deliveryWithEvent },
  })
}

export function scoped(db: Pool | PoolClient, scope: string) {
  if (typeof scope !== 'string' || !scope.length || scope.length > 128) throw new TypeError('Invalid scope')
  return async <Row extends QueryResultRow = never>(sql: string, ...args: unknown[]) => {
    return db.query<Row>(sql, [scope, ...args])
  }
}
