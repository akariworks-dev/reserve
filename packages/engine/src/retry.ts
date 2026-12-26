import { configurationFields } from './configuration.js'
import { clockTime } from './domain/clock.js'
import { requireThat } from '@akariworks/reserve-contracts'
import type { DeliveryJob, DeliveryState, ReserveOptions } from './types.js'

// A worker and a plugin can resolve different copies of the engine.
const permanent = Symbol.for('@akariworks/reserve/PermanentDeliveryError')

export class PermanentDeliveryError extends Error {
  readonly [permanent] = true
}

export function isPermanentDeliveryError(error: unknown): boolean {
  try {
    return error instanceof Error && permanent in error && error[permanent] === true
  } catch {
    // Even property access on a thrown proxy can fail. Always finish the lease.
    return false
  }
}

export type DeliveryFailure = 'interrupted' | 'temporary' | 'permanent'

export function deliveryPolicy(delivery: ReserveOptions['delivery'] = {}) {
  configurationFields(delivery, 'delivery', ['leaseMs', 'retryMs', 'maxRetryMs', 'maxAttempts', 'jitter'])
  const { leaseMs = 30000, retryMs, maxRetryMs, maxAttempts = 8, jitter = 0.25 } = delivery
  // Only queued failures use exponential backoff. Manual and interrupted sends
  // retain the fixed delay and do not consume the queue's failure budget.
  const base = retryMs === undefined ? 1000 : retryMs
  requireThat(
    Number.isSafeInteger(leaseMs) && leaseMs > 0 &&
      Number.isSafeInteger(base) && base >= 0 &&
      (maxRetryMs === undefined || (Number.isSafeInteger(maxRetryMs) && maxRetryMs >= base)) &&
      Number.isSafeInteger(maxAttempts) && maxAttempts >= 1 &&
      Number.isFinite(jitter) && jitter >= 0 && jitter <= 1,
    'invalid_delivery',
  )
  const cap = maxRetryMs ?? Math.max(300000, base)
  function retry(job: DeliveryJob | undefined, now: number, outcome: DeliveryFailure): DeliveryState {
    if (!job || outcome === 'interrupted') return deferred(now, retryMs ?? 0, job)
    const failures = (job.failures ?? 0) + 1
    const firstFailedAt = job.firstFailedAt ?? now
    const failed = { ...job, failures, firstFailedAt }
    if (outcome === 'permanent' || failures >= maxAttempts) {
      return {
        status: 'dead',
        job: {
          ...failed,
          dueAt: null,
          dead: {
            consumer: job.consumer,
            eventId: job.eventId,
            token: globalThis.crypto.randomUUID(),
            failures,
            firstFailedAt,
            stoppedAt: now,
            reason: outcome === 'permanent' ? 'permanent' : 'exhausted',
          },
        },
      }
    }
    const ceiling = Math.min(cap, base * 2 ** Math.min(53, failures - 1))
    return deferred(now, Math.ceil(ceiling * (1 - jitter * Math.random())), failed)
  }
  return { leaseMs, retry }
}

function deferred(now: number, delay: number, job?: DeliveryJob): DeliveryState {
  const after = clockTime(now + delay)
  return { status: 'retry', after, ...(job && { job: { ...job, dueAt: after } }) }
}
