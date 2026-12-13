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

export function retryPolicy({
  retryMs = 1000,
  maxRetryMs = Math.max(300000, retryMs),
  maxAttempts = 8,
  jitter = 0.25,
}: ReserveOptions['delivery'] = {}) {
  requireThat(
    Number.isSafeInteger(maxRetryMs) &&
      maxRetryMs >= retryMs &&
      Number.isSafeInteger(maxAttempts) &&
      maxAttempts >= 1 &&
      Number.isFinite(jitter) &&
      jitter >= 0 &&
      jitter <= 1,
    'invalid_delivery',
  )
  return (job: DeliveryJob, now: number, permanent: boolean): DeliveryState => {
    const failures = (job.failures ?? 0) + 1
    const firstFailedAt = job.firstFailedAt ?? now
    const failed = { ...job, failures, firstFailedAt }
    if (permanent || failures >= maxAttempts) {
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
            reason: permanent ? 'permanent' : 'exhausted',
          },
        },
      }
    }
    const ceiling = Math.min(maxRetryMs, retryMs * 2 ** Math.min(53, failures - 1))
    const after = now + Math.ceil(ceiling * (1 - jitter * Math.random()))
    requireThat(Number.isSafeInteger(after), 'invalid_clock')
    return { status: 'retry', after, job: { ...failed, dueAt: after } }
  }
}
