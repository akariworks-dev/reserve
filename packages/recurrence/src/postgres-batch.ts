import type { PostgresScope } from '@akariworks/reserve-postgres'
import { ReservationError } from '@akariworks/reserve-contracts'
import type {
  Claim, CommandRecord, DeliveryJob, DeliveryState, ReservationEvent, Resource, Service, BookingStorage, BookingWriter,
} from '@akariworks/reserve/storage'
import type { SeriesCreated } from '@akariworks/reserve-contracts/series'

import type { Edit } from './adapter.js'
import { subset } from './catalog.js'

// Writers may reuse only rows locked by this transaction.
export function postgresBatch(client: PostgresScope, scope: string) {
  const base = client.storage(scope)
  const locked = new Set<string>()
  const resources = new Map<string, Resource>()
  const services = new Map<string, Service>()
  const commands: { principal: string; key: string; body: CommandRecord }[] = []
  const events: ReservationEvent[] = []
  const deliveries: { key: string; body: DeliveryState }[] = []
  const pending: {
    claimId: string
    consumer: string
    lockKey: string
    build: Parameters<NonNullable<BookingWriter['appendDeliveries']>>[2]
  }[] = []
  let series: SeriesCreated | undefined
  let claims: Map<string, Claim> | undefined

  // Only the series view and the initial lock plan use this snapshot. Fetch
  // lazily so single exceptions and receipt replays need no series-wide read.
  async function claim(id: string) {
    if (!series) return base.claim(id)
    // A cached read must also enter the live checkout.
    const cached = claims
    if (cached) return base.transaction(async () => cached.get(id))
    const ids = series.occurrences.map(slot => slot.receipt.id)
    const { rows } = await client.query<{ ref: string; body: Claim }>(
      'SELECT ref, body FROM reserve_core.claims WHERE scope=$1 AND ref=ANY($2::text[])', [scope, ids])
    claims = new Map(rows.map(row => [row.ref, row.body]))
    return claims.get(id)
  }

  const transaction: BookingStorage['transaction'] = work => {
    return base.transaction(async tx => {
      let open = true
      function check() {
        if (!open) throw new ReservationError('transaction_lost', 503)
      }
      let afterLock = false
      const writer: BookingWriter = {
        // Keep batch-local methods inside the same lifetime as the SQL writer.
        ownerClaims: tx.ownerClaims, resources: tx.resources, busy: tx.busy,
        lockCommand: tx.lockCommand, lockKey: tx.lockKey, command: tx.command,
        save: tx.save, queueHead: tx.queueHead,
        async claim(id) {
          check()
          return claims && !afterLock ? claims.get(id) : tx.claim(id)
        },
        async services(ids) {
          check()
          return subset(services, ids) ?? tx.services(ids)
        },
        async lock(ids, serviceIds) {
          check()
          afterLock = true
          if (ids.every(id => locked.has(id))) {
            if (!serviceIds.length) return
            const staff = subset(resources, ids)
            const offers = subset(services, serviceIds)
            if (staff && offers) return { resources: staff, services: offers }
          }
          const catalog = await tx.lock(ids, serviceIds)
          for (const id of ids) locked.add(id)
          if (catalog) {
            for (const [id, row] of catalog.resources) resources.set(id, row)
            for (const [id, row] of catalog.services) services.set(id, row)
          }
          return catalog
        },
        // Each series command touches each visit once. Leave the claim and
        // allocations live in SQL for later occupancy and owner quota checks.
        // Each (claim, consumer) appears once. Defer only the outbox work
        // until all visits have been validated, still inside the same checkout.
        async appendDeliveries(claimId, queues, build) {
          check()
          for (const queue of queues) pending.push({ claimId, ...queue, build })
        },
        async record(principal, key, body) { check(); commands.push({ principal, key, body }) },
        async enqueue(event) { check(); events.push(event) },
        async setDelivery(key, body) { check(); deliveries.push({ key, body }) },
      }
      try {
        return await work(writer)
      } finally {
        open = false
      }
    })
  }

  async function prepareDeliveries(result: SeriesCreated | Edit) {
    if (!pending.length) return
    // Keep the same keys and visit/consumer order as individual appends.
    await client.query(`
      SELECT pg_advisory_xact_lock(hashtextextended(
        json_build_array('reserve_core.keys', $1::text, 'outbox'::text, q.key)::text, 0))
      FROM unnest($2::text[]) WITH ORDINALITY AS q(key, n) ORDER BY q.n`,
    [scope, pending.map(q => q.lockKey)])
    // A worker can acknowledge a predecessor while the lock statement waits.
    // Obtain a fresh READ COMMITTED snapshot before building any successor.
    const { rows } = await client.query<{ head: DeliveryJob | null }>(`
      SELECT (
        SELECT body->'job' FROM reserve_core.deliveries
        WHERE scope=$1 AND body ? 'job' AND body->'job'->>'consumer'=q.consumer
          AND body->'job'->>'claimId'=q.claim_id
        ORDER BY (body->'job'->>'revision')::bigint LIMIT 1
      ) AS head
      FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS q(claim_id, consumer, n)
      ORDER BY q.n`, [scope, pending.map(q => q.claimId), pending.map(q => q.consumer)])
    if (rows.length !== pending.length) throw new ReservationError('inconsistent_outbox', 503)
    for (const [i, { consumer, build }] of pending.entries()) {
      try {
        deliveries.push(build(consumer, rows[i].head ?? undefined))
      } catch (error) {
        if (error instanceof ReservationError && 'occurrences' in result) {
          const slot = result.occurrences.find(row => row.receipt.id === pending[i].claimId)
          if (slot) Object.assign(error, { occurrence: slot.index })
        }
        throw error
      }
    }
  }

  return {
    busy: base.busy,
    store: { ...base, claim, transaction },
    setSeries(receipt: SeriesCreated) { series = receipt },
    async flush(result: SeriesCreated | Edit) {
      if (!commands.length) return
      await prepareDeliveries(result)
      await client.query(`
        WITH recorded AS (
          INSERT INTO reserve_core.commands (scope, principal, key, body)
          SELECT $1, principal, key, body FROM jsonb_to_recordset($2::jsonb)
            AS c(principal text, key text, body jsonb)
        ), emitted AS (
          INSERT INTO reserve_core.events (scope, event_id, claim, revision, body)
          SELECT $1, e->>'eventId', e->>'id', (e->>'revision')::bigint, e
          FROM jsonb_array_elements($3::jsonb) AS e
        )
        INSERT INTO reserve_core.deliveries (scope, key, body)
        SELECT $1, key, body FROM jsonb_to_recordset($4::jsonb) AS d(key text, body jsonb)
      `, [scope, JSON.stringify(commands), JSON.stringify(events), JSON.stringify(deliveries)])
    },
  }
}
