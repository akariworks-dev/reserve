import { readLockedQueueHeads, type PostgresScope } from '@akariworks/reserve-postgres'
import { ReservationError } from '@akariworks/reserve-contracts'
import type {
  Claim, CommandRecord, OwnerActivity, DeliveryState, ReservationEvent, Resource, Service, BookingStorage, BookingWriter,
} from '@akariworks/reserve/storage'
import type { SeriesCreated } from '@akariworks/reserve-contracts/series'

import type { Edit } from './adapter.js'
import { subset } from './catalog.js'

// Read-only batches use a repeatable snapshot. Writers may reuse only locked rows.
export function postgresBatch(client: PostgresScope, scope: string, readOnly: boolean) {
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
  // The advisory lock lives until the outer PostgreSQL checkout completes,
  // including across the team selection and individual booking callbacks.
  let ownerLock: string | undefined
  let activity: { actor: string; readAt: number; rows: OwnerActivity[] } | undefined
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
        lockCommand: tx.lockCommand, command: tx.command, queueHead: tx.queueHead,
        async lockKey(kind, key) {
          check()
          await tx.lockKey(kind, key)
          if (kind === 'owner') ownerLock = key
        },
        // Only a new series adds visits monotonically under one owner lock.
        // Retain deadlines and ends so the engine can reassess each visit at its decision time.
        async ownerActivity(actor, now) {
          check()
          if (!tx.ownerActivity) return tx.ownerClaims(actor, now)
          if (series || (!readOnly && ownerLock !== actor)) return tx.ownerActivity(actor, now)
          if (!activity || actor !== activity.actor || now < activity.readAt) {
            activity = { actor, readAt: now, rows: await tx.ownerActivity(actor, now) }
          }
          return activity.rows
        },
        async save(claim) {
          check()
          await tx.save(claim)
          if (!activity || series || claim.revision !== 1 || claim.status !== 'pending' ||
              claim.actor !== activity.actor || ownerLock !== claim.actor) {
            activity = undefined
            return
          }
          const { id, status, expiresAt, lines } = claim
          activity.rows.push({ id, status, expiresAt, lines: lines.map(({ endTime }) => ({ endTime })) })
        },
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
    const heads = await readLockedQueueHeads(client, scope, pending)
    for (const [i, { consumer, build }] of pending.entries()) {
      try {
        deliveries.push(build(consumer, heads[i]))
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
    store: {
      ...base, claim, transaction,
      // Team selection reads outside a writer callback. Enter the live checkout
      // even for a cache hit, just like claim() above.
      ownerActivity: (actor: string, now: number) =>
        transaction(tx => tx.ownerActivity!(actor, now)),
    },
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
