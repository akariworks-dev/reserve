import type { DeliveryWriter, QueueAppender, QueueWriter } from './capabilities.js'
import { id, requireThat } from '@akariworks/reserve-contracts'
import type {
  DeliveryJob,
  Options,
  ReserveOutbox,
  ReserveOptions,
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
function queueKey(consumer: string, claimId: string) {
  return JSON.stringify([consumer, claimId])
}

function lockQueue(tx: Pick<QueueAppender, 'lockKey'>, consumer: string, claimId: string) {
  return tx.lockKey('outbox', queueKey(consumer, claimId))
}

export async function scheduleDeliveries(
  tx: QueueAppender,
  { scope, targets }: NonNullable<Options['outbox']>,
  event: ReservationEvent,
) {
  const { id: claimId, eventId, revision, occurredAt } = event
  function build(consumer: string, head?: DeliveryJob) {
    requireThat(
      !head || ((head.dead || head.dueAt !== null) && head.revision < revision),
      'inconsistent_outbox',
      503,
    )
    return {
      key: deliveryKey(scope, eventId, consumer),
      body: {
        status: 'queued' as const,
        job: { claimId, eventId, revision, consumer, dueAt: head ? null : occurredAt },
      },
    }
  }
  // Targets are sorted at startup so that all writers lock them in the same order.
  if (targets.length > 1 && tx.appendDeliveries) {
    const queues = targets.map(consumer => ({ consumer, lockKey: queueKey(consumer, claimId) }))
    return tx.appendDeliveries(claimId, queues, build)
  }
  for (const consumer of targets) {
    await lockQueue(tx, consumer, claimId)
    const { key, body } = build(consumer, await tx.queueHead(consumer, claimId))
    await tx.setDelivery(key, body)
  }
}

// Remove the indexed job and make the next pending revision visible atomically.
// A gap in revision numbers is valid if a target was temporarily disabled.
export async function acknowledge(
  tx: QueueWriter,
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

export function independentStorage(store: Storage) {
  requireThat(store && !store.joined, 'independent_storage_required', 503)
  return store
}

async function inspectOutbox(
  store: Storage,
  consumer: string,
  clock: () => number,
): Promise<OutboxHealth> {
  id(consumer)
  return independentStorage(store).transaction(async (tx: Pick<Transaction, 'outboxStats'>) => {
    const now = clock()
    requireThat(Number.isSafeInteger(now), 'invalid_clock')
    const { pending, blocked, due, leased, retrying, dead, firstFailedAt, earliestDueAt } =
      await tx.outboxStats(consumer, now)
    const oldestDueMs = earliestDueAt === null ? 0 : Math.max(0, now - earliestDueAt)
    return {
      pending,
      blocked,
      due,
      leased,
      retrying,
      dead,
      oldestDueMs,
      oldestFailureMs: firstFailedAt === null ? 0 : Math.max(0, now - firstFailedAt),
    }
  })
}

export function outboxManagement(
  storage: ReserveOptions['storage'],
  clock: () => number = Date.now,
): Pick<ReserveOutbox, 'inspectOutbox' | 'listDeadLetters' | 'resumeDelivery'> {
  return {
    inspectOutbox: ({ scope, consumer }) => inspectOutbox(storage(id(scope)), consumer, clock),
    async listDeadLetters({ scope, consumer, limit = 25 }) {
      requireThat(Number.isSafeInteger(limit) && limit > 0 && limit <= 100, 'invalid_limit')
      const store = independentStorage(storage(id(scope)))
      return store.transaction((tx: Pick<Transaction, 'deadLetters'>) =>
        tx.deadLetters(id(consumer), limit),
      )
    },
    async resumeDelivery({ scope, consumer, eventId, token }) {
      const key = deliveryKey(id(scope), id(eventId), id(consumer))
      id(token)
      await independentStorage(storage(scope)).transaction(async (tx: DeliveryWriter) => {
        await tx.lockKey('delivery', key)
        const state = await tx.delivery(key)
        requireThat(
          state?.status === 'dead' && state.job.dead.token === token,
          'stale_dead_letter',
          409,
        )
        const { claimId, revision } = state.job
        await lockQueue(tx, consumer, claimId)
        const head = await tx.queueHead(consumer, claimId)
        requireThat(
          head?.eventId === eventId && head.dead?.token === token,
          'inconsistent_outbox',
          503,
        )
        const dueAt = clock()
        requireThat(Number.isSafeInteger(dueAt), 'invalid_clock')
        await tx.setDelivery(key, {
          status: 'queued',
          job: { claimId, revision, eventId, consumer, dueAt },
        })
      })
    },
  }
}
