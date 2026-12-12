import type { CollectionAfterChangeHook, Payload, PayloadRequest, Where } from 'payload'

import { randomUUID } from 'node:crypto'
import {
  APIError,
  commitTransaction,
  createLocalReq,
  initTransaction,
  killTransaction,
} from 'payload'

import type { ReservationEvent } from '../../application/dispatchReservationEvents.js'
import type { ID } from './catalog.js'

import { retryOnWriteConflict } from '../../utilities/retryOnWriteConflict.js'

export const enqueueReservationEvent =
  (collection: string, versioned: boolean): CollectionAfterChangeHook =>
  async ({ collection: reservations, context, doc, operation, previousDoc, req }) => {
    if (context?.skipReservationHooks) {
      return doc
    }
    if ((await req.transactionID) == null) {
      throw new APIError('Outbox requires a transaction', 503)
    }
    // Payload applies response selection and read access before afterChange.
    // Read missing fields inside this transaction without exposing them to the caller.
    const source =
      typeof doc.status === 'string' && (!versioned || typeof doc.revision === 'number')
        ? doc
        : await req.payload.db.findOne({
            collection: reservations.slug,
            req,
            where: { id: { equals: doc.id } },
          })
    if (typeof source?.status !== 'string' || (versioned && typeof source.revision !== 'number')) {
      throw new Error('Missing reservation event fields')
    }
    const event: ReservationEvent = {
      type:
        operation === 'create'
          ? 'reservation.created'
          : previousDoc?.status === source.status
            ? 'reservation.updated'
            : 'reservation.statusChanged',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      ...(operation === 'update' && { previousStatus: previousDoc.status as string }),
      reservationId: doc.id as ID,
      ...(versioned && { revision: source.revision as number }),
      status: source.status,
    }
    const saved = await req.payload.db.create({
      collection,
      data: {
        attempts: 0,
        availableAt: event.occurredAt,
        event,
        eventId: event.eventId,
        reservationId: String(event.reservationId),
        revision: event.revision,
        state: 'pending',
      },
      req,
    })
    if (!saved) {
      throw new Error('Failed to store reservation event')
    }
    return doc
  }

type RecordState = 'dead' | 'delivered' | 'leased' | 'pending'
type Row = {
  attempts: number
  availableAt: string
  event: ReservationEvent
  id: ID
  lease?: null | string
  state: RecordState
}
type Change = Partial<Pick<Row, 'attempts' | 'availableAt' | 'lease'>> & Pick<Row, 'state'>

export function outboxStore(payload: Payload, collection: string) {
  const { db } = payload
  // Drizzle's updateOne(where) looks up an ID before updating it. Force
  // contention by writing first and check lease ownership under that lock.
  async function change(
    id: ID,
    decide: (row: Row, req: PayloadRequest) => Change | Promise<Change | undefined> | undefined,
  ) {
    return retryOnWriteConflict(
      async () => {
        const req = await createLocalReq({}, payload)
        try {
          if (!(await initTransaction(req))) {
            throw new Error('Outbox requires a transaction')
          }
          const row = (await db.updateOne({
            id,
            collection,
            data: { writeLock: randomUUID() },
            req,
          })) as unknown as null | Row
          const patch = row && (await decide(row, req))
          const result = patch
            ? ((await db.updateOne({ id, collection, data: patch, req })) as unknown as null | Row)
            : null
          await commitTransaction(req)
          return result
        } finally {
          await killTransaction(req)
        }
      },
      { db },
    )
  }
  return {
    async claim(id: ID, lease: string, leaseMs: number) {
      const claimed = await change(id, async (row, req) => {
        if (
          !['leased', 'pending'].includes(row.state) ||
          new Date(row.availableAt).getTime() > Date.now()
        ) {
          return
        }
        // The reservation lock serializes versioned writes. An earlier event
        // is already committed by the time a later revision becomes visible.
        const { reservationId, revision } = row.event
        if (revision !== undefined && revision > 1) {
          const earlier = await db.findOne({
            collection,
            req,
            where: {
              reservationId: { equals: String(reservationId) },
              revision: { less_than: revision },
              state: { in: ['pending', 'leased'] },
            },
          })
          if (earlier) {
            // Defer this row so a blocked stream cannot starve the next batch.
            return {
              availableAt: new Date(Date.now() + 1000).toISOString(),
              state: 'pending' as const,
            }
          }
        }
        return {
          attempts: row.attempts + 1,
          availableAt: new Date(Date.now() + leaseMs).toISOString(),
          lease,
          state: 'leased' as const,
        }
      })
      return claimed?.state === 'leased' && claimed.lease === lease ? claimed : null
    },
    async due(limit: number) {
      const where: Where = {
        availableAt: { less_than_equal: new Date().toISOString() },
        state: { in: ['pending', 'leased'] },
      }
      const { docs } = await payload.find({
        collection,
        depth: 0,
        limit,
        overrideAccess: true,
        select: { eventId: true },
        sort: 'availableAt',
        where,
      })
      return docs.map((doc) => doc.id)
    },
    settle: (id: ID, lease: string, state: Exclude<RecordState, 'leased'>, delayMs: number) =>
      change(id, (row) =>
        row.state === 'leased' && row.lease === lease
          ? { availableAt: new Date(Date.now() + delayMs).toISOString(), lease: null, state }
          : undefined,
      ),
  }
}

/** Privileged worker health check. Independent counts are approximate during live writes. */
export async function inspectReservationQueue(payload: Payload, slug = 'reservation-outbox') {
  const now = Date.now()
  const where: Where = {
    availableAt: { less_than_equal: new Date(now).toISOString() },
    state: { in: ['pending', 'leased'] },
  }
  const [due, dead, leased, first] = await Promise.all([
    payload.count({ collection: slug, overrideAccess: true, where }),
    payload.count({ collection: slug, overrideAccess: true, where: { state: { equals: 'dead' } } }),
    payload.count({
      collection: slug,
      overrideAccess: true,
      where: {
        availableAt: { greater_than: new Date(now).toISOString() },
        state: { equals: 'leased' },
      },
    }),
    payload.find({
      collection: slug,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      select: { availableAt: true },
      sort: 'availableAt',
      where,
    }),
  ])
  const oldest = first.docs[0] as unknown as { availableAt: string } | undefined
  return {
    dead: dead.totalDocs,
    due: due.totalDocs,
    leased: leased.totalDocs,
    oldestDueMs: oldest ? Math.max(0, now - Date.parse(oldest.availableAt)) : 0,
  }
}
