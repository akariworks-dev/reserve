import { id, requireThat } from '@reserve/contracts'
import type {
  DeliveryJob,
  Options,
  OutboxHealth,
  ReservationEvent,
  Storage,
  Transaction,
} from './types.js'

export function outboxTargets(names?: readonly string[]) {
  if (names === undefined) return
  requireThat(Array.isArray(names) && names.length > 0 && names.length <= 100, 'invalid_outbox')
  const targets = Array.from(names, id).sort()
  requireThat(new Set(targets).size === targets.length, 'duplicate_consumer')
  return targets
}

export function deliveryKey(scope: string, eventId: string, consumer: string) {
  return JSON.stringify([scope, eventId, consumer])
}

// Writers and acknowledgments share this lock. Without it, a concurrent append
// could see a predecessor just as the worker checks for its successor.
function lockQueue(tx: Transaction, consumer: string, claimId: string) {
  return tx.lockKey('outbox', JSON.stringify([consumer, claimId]))
}

export async function scheduleDeliveries(
  tx: Transaction,
  { scope, targets }: NonNullable<Options['outbox']>,
  event: ReservationEvent,
) {
  const { id: claimId, eventId, revision, occurredAt } = event
  // Targets are sorted at startup so that all writers lock them in the same order.
  for (const consumer of targets) {
    await lockQueue(tx, consumer, claimId)
    const head = await tx.queueHead(consumer, claimId)
    requireThat(
      !head || (head.dueAt !== null && head.revision < revision),
      'inconsistent_outbox',
      503,
    )
    await tx.setDelivery(deliveryKey(scope, eventId, consumer), {
      status: 'queued',
      job: { claimId, eventId, revision, consumer, dueAt: head ? null : occurredAt },
    })
  }
}

// Remove the indexed job and make the next pending revision visible atomically.
// A gap in revision numbers is valid if a target was temporarily disabled.
export async function acknowledge(
  tx: Transaction,
  scope: string,
  key: string,
  deliveredAt: number,
  job?: DeliveryJob,
) {
  if (job) await lockQueue(tx, job.consumer, job.claimId)
  await tx.setDelivery(key, { status: 'delivered', deliveredAt })
  if (!job) return
  const next = await tx.queueHead(job.consumer, job.claimId)
  if (!next) return
  requireThat(next.revision > job.revision && next.dueAt === null, 'inconsistent_outbox', 503)
  await tx.setDelivery(deliveryKey(scope, next.eventId, job.consumer), {
    status: 'queued',
    job: { ...next, dueAt: deliveredAt },
  })
}

export async function inspectOutbox(
  store: Storage,
  consumer: string,
  clock: () => number = Date.now,
): Promise<OutboxHealth> {
  id(consumer)
  requireThat(store && !store.joined, 'independent_storage_required', 503)
  return store.transaction(async (tx) => {
    const now = clock()
    requireThat(Number.isSafeInteger(now), 'invalid_clock')
    const { pending, blocked, due, leased, retrying, earliestDueAt } = await tx.outboxStats(
      consumer,
      now,
    )
    const oldestDueMs = earliestDueAt === null ? 0 : Math.max(0, now - earliestDueAt)
    return { pending, blocked, due, leased, retrying, oldestDueMs }
  })
}
