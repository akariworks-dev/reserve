import { ReservationError } from '@akariworks/reserve/storage'
import type { DeadLetter, DeliveryJob, DeliveryState, ReservationEvent, Transaction } from '@akariworks/reserve/storage'
import type { Query, Body, guarded } from './session.js'

type Outbox = Pick<Transaction,
  'queueHead' | 'dueDeliveries' | 'deadLetters' | 'outboxStats' | 'event' | 'delivery' | 'setDelivery'
>

export function outbox(query: Query): Outbox {
  return {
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
    async deadLetters(consumer, limit) {
      const { rows } = await query<{ letter: DeadLetter }>(`SELECT body->'job'->'dead' AS letter FROM reserve_core.deliveries
        WHERE scope=$1 AND body ? 'job' AND body->'job'->>'consumer'=$2 AND body->>'status'='dead'
        ORDER BY (body->'job'->'dead'->>'stoppedAt')::bigint, key LIMIT $3`, consumer, limit)
      return rows.map(row => row.letter)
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
  }
}

export type QueueRef = { claimId: string; consumer: string; lockKey: string }

export async function lockedQueueHeads(query: Query, pending: readonly QueueRef[]) {
  // Keep the same keys and visit/consumer order as individual appends.
  await query(`
    SELECT pg_advisory_xact_lock(hashtextextended(
      json_build_array('reserve_core.keys', $1::text, 'outbox'::text, q.key)::text, 0))
    FROM unnest($2::text[]) WITH ORDINALITY AS q(key, n) ORDER BY q.n`,
  pending.map(q => q.lockKey))
  // A worker can acknowledge a predecessor while the lock statement waits.
  // Obtain a fresh READ COMMITTED snapshot before building any successor.
  const { rows } = await query<{ head: DeliveryJob | null }>(`
    SELECT (
      SELECT body->'job' FROM reserve_core.deliveries
      WHERE scope=$1 AND body ? 'job' AND body->'job'->>'consumer'=q.consumer
        AND body->'job'->>'claimId'=q.claim_id
      ORDER BY (body->'job'->>'revision')::bigint LIMIT 1
    ) AS head
    FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS q(claim_id, consumer, n)
    ORDER BY q.n`, pending.map(q => q.claimId), pending.map(q => q.consumer))
  if (rows.length !== pending.length) throw new ReservationError('inconsistent_outbox', 503)
  return rows.map(({ head }) => head ?? undefined)
}

export function outboxCapabilities(tx: Transaction, { query, watch }: ReturnType<typeof guarded>) {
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
    const heads = await lockedQueueHeads(query, queues.map(queue => ({ claimId, ...queue })))
    const entries = queues.map(({ consumer }, i) => build(consumer, heads[i]))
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
  return {
    // Cover the gaps between the lock, head read and insert as well as each query.
    appendDeliveries: { value: (...args: Parameters<typeof appendDeliveries>) => watch(appendDeliveries(...args)) },
    deliveryWithEvent: { value: deliveryWithEvent },
  }
}
