import type { Payload } from 'payload'

import { randomUUID } from 'node:crypto'

import type { ResourceID } from '../contracts.js'
import type { DeliveryRunner } from '../integrations/delivery.js'

import { outboxStore } from '../adapters/payload/outbox.js'
import { deliverWithPromise } from '../integrations/delivery.js'

export type ReservationEvent = {
  eventId: string
  occurredAt: string
  previousStatus?: string
  reservationId: ResourceID
  revision?: number
  status: string
  type: 'reservation.created' | 'reservation.statusChanged' | 'reservation.updated'
}

export type DispatchOptions = {
  deliver: (
    event: Readonly<ReservationEvent>,
    context: { attempt: number; signal: AbortSignal },
  ) => Promise<'discard' | void>
  leaseMs?: number
  limit?: number
  maxAttempts?: number
  retryDelayMs?: number
  runner?: DeliveryRunner
  signal?: AbortSignal
  slug?: string
  timeoutMs?: number
}

/** Process one bounded batch from a host job. The receiver deduplicates by
 * eventId. A process may stop after sending and before recording success. */
export async function dispatchReservationEvents(payload: Payload, options: DispatchOptions) {
  const {
    slug = 'reservation-outbox',
    deliver,
    leaseMs = 30000,
    limit = 25,
    maxAttempts = 8,
    retryDelayMs = 1000,
    runner = deliverWithPromise,
    signal,
    timeoutMs = 10000,
  } = options
  if (
    ![leaseMs, limit, maxAttempts, retryDelayMs, timeoutMs].every(
      (n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647,
    ) ||
    timeoutMs >= leaseMs ||
    limit > 1000
  ) {
    throw new RangeError(
      'Invalid dispatch options. Use a batch of at most 1000 and a timeout shorter than the lease.',
    )
  }
  const store = outboxStore(payload, slug)
  const result = { dead: 0, delivered: 0, lost: 0, retried: 0 }
  if (signal?.aborted) {
    return result
  }
  for (const id of await store.due(limit)) {
    if (signal?.aborted) {
      break
    }
    const lease = randomUUID()
    const row = await store.claim(id, lease, leaseMs)
    if (!row) {
      continue
    }
    const outcome = await runner({
      run: (attemptSignal) => deliver(row.event, { attempt: row.attempts, signal: attemptSignal }),
      signal,
      timeoutMs,
    })
    const state =
      outcome === 'delivered'
        ? 'delivered'
        : outcome === 'discard' || (outcome !== 'interrupted' && row.attempts >= maxAttempts)
          ? 'dead'
          : 'pending'
    const delay =
      state === 'pending'
        ? Math.min(3600000, retryDelayMs * 2 ** Math.min(row.attempts - 1, 24))
        : 0
    const settled = await store.settle(id, lease, state, delay)
    if (!settled) {
      result.lost++
    } else {
      result[state === 'pending' ? 'retried' : state]++
    }
    if (outcome === 'interrupted') {
      break
    }
  }
  return result
}
