import { ReservationError } from '@akariworks/reserve'
import type { DeliveryState, ReservationEvent, Transaction } from '@akariworks/reserve/storage'
import { identity, equals, type Doc, type LocalRows } from './local.js'
import { session } from './request.js'
import { collectionTable, drizzle } from './sql.js'

type Outbox = Pick<Transaction,
  'queueHead' | 'dueDeliveries' | 'deadLetters' | 'outboxStats' | 'event' | 'delivery' | 'setDelivery' | 'enqueue'
>

export function outboxStorage(rows: LocalRows): Outbox {
  const { payload, req, expected, scope, names, local, one, update, create } = rows
  async function deliveryQuery(consumer: string) {
    const db = payload.db
    const table = collectionTable(db, names.deliveries)
    if (!table || !['sqlite', 'postgres'].includes(db.name)) {
      throw new ReservationError('outbox_stats_unavailable', 503)
    }
    const { sql, and, eq } = await drizzle(db)
    const tx = await session(payload, req, expected)
    const status = db.name === 'sqlite'
      ? sql`json_extract(${table.body}, '$.status')`
      : sql`(${table.body}->>'status')`
    const where = and(eq(table.scope, scope), eq(table.consumerRef, identity(consumer)))
    return { sql, tx, table, status, where, and }
  }
  return {
    async queueHead(consumer, claimId) {
      const { docs } = await payload.find({
        ...local, collection: names.deliveries, limit: 1, sort: 'jobRevision',
        where: { scope: equals(scope), queueRef: equals(identity(consumer, claimId)) },
      })
      return docs[0]?.body.job
    },
    async dueDeliveries(consumers, now, limit) {
      const { docs } = await payload.find({
        ...local, collection: names.deliveries, limit, sort: ['dueAt', 'identity'],
        where: { scope: equals(scope), consumerRef: { in: consumers.map(name => identity(name)) },
          dueAt: { less_than_equal: now } },
      })
      return docs.map(doc => doc.body.job)
    },
    async deadLetters(consumer, limit) {
      const { sql, tx, table, status, where, and } = await deliveryQuery(consumer)
      const stopped = payload.db.name === 'sqlite'
        ? sql`json_extract(${table.body}, '$.job.dead.stoppedAt')`
        : sql`(${table.body}->'job'->'dead'->>'stoppedAt')::bigint`
      const fields = { body: table.body }
      const filter = and(where, sql`${status} = 'dead'`)
      const rows: { body: Extract<DeliveryState, { status: 'dead' }> }[] = await ('execute' in tx
        ? tx.select(fields).from(table).where(filter).orderBy(stopped, table.id).limit(limit)
        : tx.select(fields).from(table).where(filter).orderBy(stopped, table.id).limit(limit))
      return rows.map(({ body }) => body.job.dead)
    },
    async outboxStats(consumer, now) {
      // One SQL snapshot. Separate Local API counts can straddle an acknowledgment.
      const { sql, tx, table, status, where } = await deliveryQuery(consumer)
      const failed = payload.db.name === 'sqlite'
        ? sql`json_extract(${table.body}, '$.job.firstFailedAt')`
        : sql`(${table.body}->'job'->>'firstFailedAt')::bigint`
      const fields = {
        pending: sql`count(*)`.mapWith(Number),
        dead: sql`count(*) filter (where ${status} = 'dead')`.mapWith(Number),
        firstFailedAt: sql`min(${failed})`.mapWith(Number),
        blocked: sql`count(*) filter (where ${table.dueAt} is null and ${status} <> 'dead')`.mapWith(Number),
        due: sql`count(*) filter (where ${table.dueAt} <= ${now})`.mapWith(Number),
        leased: sql`count(*) filter (where ${status} = 'leased' and ${table.dueAt} > ${now})`.mapWith(Number),
        retrying: sql`count(*) filter (where ${status} = 'retry')`.mapWith(Number),
        earliestDueAt: sql`min(${table.dueAt})`.mapWith(Number),
      }
      const query = 'execute' in tx ? tx.select(fields).from(table) : tx.select(fields).from(table)
      const [row] = await query.where(where)
      return row
    },
    async event(id) {
      return (await one<Doc<ReservationEvent>>(names.events, identity(scope, id)))?.body
    },
    async delivery(key) {
      return (await one<Doc<DeliveryState>>(names.deliveries, identity(scope, key)))?.body
    },
    async setDelivery(key, body) {
      const hash = identity(scope, key)
      const row = await one<Doc<DeliveryState>>(names.deliveries, hash)
      const job = 'job' in body ? body.job : undefined
      const data = {
        body,
        consumerRef: job ? identity(job.consumer) : null,
        queueRef: job ? identity(job.consumer, job.claimId) : null,
        jobRevision: job?.revision ?? null,
        dueAt: job?.dueAt ?? null,
      }
      if (row) await update(names.deliveries, row.id, data)
      else await create(names.deliveries, { identity: hash, ...data })
    },
    async enqueue(body) {
      await create(names.events, { identity: identity(scope, body.eventId), body })
    },
  }
}
